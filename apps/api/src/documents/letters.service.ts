import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';
import { documentParties, requireLicense, sha256 } from '../psychiatry/common';
import { ClinicHeader, fmt, Prescriber } from '../psychiatry/pdf';
import { documentPdf } from './document-pdf';
import { deliverSchema, LETTER_KINDS, letterRequestSchema, letterUpdateSchema, reasonSchema, templateSchema } from './documents.schemas';

const isFrontDesk = (a: Actor) => a.roles.includes('DIRECCION') || a.roles.includes('RECEPCION');
const longDate = (d: string | null, tz = 'UTC') => d
  ? new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: tz }).format(new Date(d.length === 10 ? `${d}T12:00:00Z` : d))
  : '[sin dato]';

/** Lo que se firma al aprobar: el PDF siempre se genera de aquí. */
interface LetterSnapshot {
  v: 1; id: string; folio: string; approvedAt: string; verificationCode: string; title: string; addressee: string; body: string;
  clinic: ClinicHeader; signer: Prescriber; patient: { name: string };
}

interface LetterRow {
  id: string; patient_id: string; kind: string; title: string; signer_id: string; requested_by: string; requested_at: Date;
  addressee: string; body_enc: string; status: string; folio: string | null; approved_at: Date | null; content_hash: string | null;
  verification_code: string | null; decision_reason: string | null; delivered_at: Date | null; delivery_method: string | null;
  delivered_to: string | null; cancelled_at: Date | null; cancel_reason: string | null;
  paciente: string; firmante: string; solicitante: string; entregada_por: string | null;
}

/**
 * Cartas (D3): plantilla estándar con datos administrativos; las aprueba y firma
 * el profesional; Recepción las imprime o envía y registra la entrega.
 */
@Injectable()
export class LettersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly notifications: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  verifyUrl(code: string) {
    return `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/verificar/carta/${code}`;
  }

  // --- Plantillas -------------------------------------------------------
  templates(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT kind, title, body, updated_at FROM letter_templates ORDER BY array_position($1::letter_kind[], kind)`, [LETTER_KINDS])).rows);
  }

  updateTemplate(actor: Actor, kind: string, input: z.infer<typeof templateSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rowCount } = await db.query(
        `UPDATE letter_templates SET title = $2, body = $3, updated_by = app_user_id(), updated_at = now() WHERE kind = $1`,
        [kind, input.title, input.body]);
      if (!rowCount) throw new NotFoundException('Plantilla no encontrada');
      return { ok: true };
    });
  }

  // --- Consulta ---------------------------------------------------------
  /** Bandeja: Recepción y Dirección ven todas; cada profesional, las que firma o pidió. */
  queue(actor: Actor, status: string | undefined, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows } = await db.query<LetterRow>(
        `${SELECT_LETTER} WHERE ($1::letter_status IS NULL OR l.status = $1) ORDER BY l.requested_at DESC LIMIT 200`, [status ?? null]);
      return rows.map((r) => this.summary(actor, r));
    });
  }

  listForPatient(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows } = await db.query<LetterRow>(`${SELECT_LETTER} WHERE l.patient_id = $1 ORDER BY l.requested_at DESC`, [patientId]);
      return rows.map((r) => this.summary(actor, r));
    });
  }

  get(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      const { body, snapshot, integra } = this.open(r);
      await this.audit.log(db, { action: 'VIEW', entityType: 'letter', entityId: id, patientId: r.patient_id,
        accessBasis: r.signer_id === actor.userId ? 'AUTOR' : isFrontDesk(actor) ? (actor.roles.includes('DIRECCION') ? 'DIRECCION' : 'RECEPCION') : 'SOLICITANTE' });
      return { ...this.summary(actor, r), cuerpo: snapshot?.body ?? body, integra, huella: r.content_hash,
        verificacion: r.verification_code ? this.verifyUrl(r.verification_code) : null };
    });
  }

  // --- Flujo ------------------------------------------------------------
  request(actor: Actor, patientId: string, input: z.infer<typeof letterRequestSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      // Un profesional solo pide cartas que él mismo firmará: así los datos de citas que se insertan son los suyos.
      if (!isFrontDesk(actor) && input.signerId !== actor.userId) {
        throw new ForbiddenException('Solo puedes solicitar cartas que firmarás tú; Recepción las solicita para cualquier profesional');
      }
      const { rows: [p] } = await db.query('SELECT id FROM patients WHERE id = $1 AND archived_at IS NULL', [patientId]);
      if (!p) throw new NotFoundException('Paciente no encontrado');
      const { rows: [tpl] } = await db.query<{ title: string; body: string }>('SELECT title, body FROM letter_templates WHERE kind = $1', [input.kind]);
      if (!tpl) throw new NotFoundException('No hay plantilla para ese tipo de carta');
      const vars = await this.variables(db, patientId, input.signerId);
      if (!vars) throw new BadRequestException('Ese profesional no atiende ni atendió a este paciente');
      // Una constancia de asistencia sin asistencias registradas no se emite (ni se deja solicitar).
      if (vars.sesiones === '0' && (input.kind === 'CONSTANCIA_ASISTENCIA' || /\{\{\s*(sesiones|ultima_sesion)\s*\}\}/.test(tpl.body))) {
        throw new BadRequestException(`${vars.paciente} no tiene sesiones con asistencia registrada con ${vars.profesional}. `
          + 'Marca las citas como «Asistió» en la agenda y vuelve a solicitarla.');
      }
      const body = render(tpl.body, { ...vars, destinatario: input.addressee });
      const id = randomUUID();
      await db.query(
        `INSERT INTO letters (id, clinic_id, patient_id, kind, title, signer_id, requested_by, addressee, body_enc)
         VALUES ($1, app_clinic_id(), $2, $3, $4, $5, app_user_id(), $6, $7)`,
        [id, patientId, input.kind, input.title ?? tpl.title, input.signerId, input.addressee, this.encBody(id, body)]);
      if (input.signerId !== actor.userId) {
        await this.notifications.notify(db, [input.signerId], { kind: 'LETTER_REQUESTED',
          title: `Carta por revisar y firmar: ${vars.paciente}`, link: '/cartas' });
      }
      return { id };
    });
  }

  update(actor: Actor, id: string, input: z.infer<typeof letterUpdateSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.status !== 'SOLICITADA') throw new ConflictException('Solo se edita una carta pendiente de aprobación');
      if (r.signer_id !== actor.userId && r.requested_by !== actor.userId) throw new ForbiddenException('Solo quien la solicitó o el firmante la editan');
      await db.query(`UPDATE letters SET addressee = coalesce($2, addressee), title = coalesce($3, title), body_enc = coalesce($4, body_enc) WHERE id = $1`,
        [id, input.addressee ?? null, input.title ?? null, input.body ? this.encBody(id, input.body) : null]);
      return { ok: true };
    });
  }

  approve(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.signer_id !== actor.userId) throw new ForbiddenException('Solo el profesional firmante aprueba la carta');
      if (r.status !== 'SOLICITADA') throw new ConflictException('La carta ya no está pendiente');
      const { body } = this.open(r);
      if (/\[sin dato\]/.test(body)) throw new BadRequestException('La carta tiene datos faltantes («[sin dato]»): edítala antes de aprobarla');
      const parties = await documentParties(db, r.patient_id, actor.userId);
      requireLicense(parties.prescriber);
      const { rows: [{ folio }] } = await db.query<{ folio: string }>(`SELECT next_folio('CAR') AS folio`);
      const snapshot: LetterSnapshot = { v: 1, id, folio, approvedAt: new Date().toISOString(), verificationCode: randomBytes(18).toString('base64url'),
        title: r.title, addressee: r.addressee, body, clinic: parties.clinic, signer: parties.prescriber, patient: { name: parties.patient.name } };
      const json = JSON.stringify(snapshot);
      const hash = sha256(json);
      await db.query(
        `UPDATE letters SET status = 'APROBADA', approved_at = $2, folio = $3, content_hash = $4, verification_code = $5, body_enc = $6,
                signer_name = $7, signer_license = $8, patient_initials = $9 WHERE id = $1`,
        [id, snapshot.approvedAt, folio, hash, snapshot.verificationCode, this.crypto.encrypt(json, `letter:${id}`),
         parties.prescriber.name, parties.prescriber.license, parties.initials]);
      const notice = { kind: 'LETTER_APPROVED', title: `Carta ${folio} aprobada: lista para entregar`, link: '/cartas' };
      await this.notifications.notifyRole(db, 'RECEPCION', notice, actor.userId);
      if (r.requested_by !== actor.userId) await this.notifications.notify(db, [r.requested_by], notice);
      await this.audit.log(db, { action: 'LETTER_APPROVED', entityType: 'letter', entityId: id, patientId: r.patient_id,
        accessBasis: 'AUTOR', details: { folio, huella: hash } });
      return { folio };
    });
  }

  reject(actor: Actor, id: string, input: z.infer<typeof reasonSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.signer_id !== actor.userId) throw new ForbiddenException('Solo el profesional firmante rechaza la carta');
      if (r.status !== 'SOLICITADA') throw new ConflictException('La carta ya no está pendiente');
      await db.query(`UPDATE letters SET status = 'RECHAZADA', decision_reason = $2 WHERE id = $1`, [id, input.reason]);
      if (r.requested_by !== actor.userId) {
        await this.notifications.notify(db, [r.requested_by], { kind: 'LETTER_REJECTED', title: `${r.firmante} no aprobó la carta de ${r.paciente}`,
          body: input.reason, link: '/cartas' });
      }
      return { ok: true };
    });
  }

  deliver(actor: Actor, id: string, input: z.infer<typeof deliverSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.status !== 'APROBADA') throw new ConflictException(r.status === 'ENTREGADA' ? 'La carta ya se entregó' : 'Solo se entrega una carta aprobada');
      await db.query(
        `UPDATE letters SET status = 'ENTREGADA', delivered_at = now(), delivered_by = app_user_id(), delivery_method = $2, delivered_to = $3 WHERE id = $1`,
        [id, input.method, input.deliveredTo]);
      return { ok: true };
    });
  }

  cancel(actor: Actor, id: string, input: z.infer<typeof reasonSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      const dir = actor.roles.includes('DIRECCION');
      if (r.status === 'SOLICITADA' ? r.requested_by !== actor.userId && !dir
        : ['APROBADA', 'ENTREGADA'].includes(r.status) ? r.signer_id !== actor.userId && !dir : true) {
        throw new ForbiddenException(r.status === 'SOLICITADA' ? 'Solo quien la solicitó o Dirección la cancelan'
          : ['APROBADA', 'ENTREGADA'].includes(r.status) ? 'Solo el firmante o Dirección cancelan una carta aprobada' : 'La carta ya no cambia');
      }
      await db.query(`UPDATE letters SET status = 'CANCELADA', cancelled_at = now(), cancelled_by = app_user_id(), cancel_reason = $2 WHERE id = $1`,
        [id, input.reason]);
      await this.audit.log(db, { action: 'LETTER_CANCELLED', entityType: 'letter', entityId: id, patientId: r.patient_id, details: { folio: r.folio } });
      return { ok: true };
    });
  }

  pdf(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (!r.approved_at) throw new ConflictException('La carta aún no está aprobada');
      const { snapshot, integra } = this.open(r);
      if (!snapshot || !integra) throw new ConflictException('La carta no coincide con su huella; no se puede imprimir. Avisa a Dirección.');
      const { rows: [{ timezone }] } = await db.query('SELECT timezone FROM clinics WHERE id = app_clinic_id()');
      await this.audit.log(db, { action: 'LETTER_PRINTED', entityType: 'letter', entityId: id, patientId: r.patient_id, details: { folio: r.folio } });
      const buffer = await documentPdf({
        clinic: snapshot.clinic, kindLabel: 'CARTA', folio: snapshot.folio, dateText: fmt(snapshot.approvedAt, timezone),
        title: snapshot.title, addressee: snapshot.addressee, sections: [{ text: snapshot.body }],
        signature: { kind: 'PROFESIONAL', signer: snapshot.signer }, verifyUrl: this.verifyUrl(snapshot.verificationCode),
        footerText: `Carta ${snapshot.folio} · Huella ${r.content_hash!.slice(0, 16)}`,
        cancelled: r.cancelled_at ? { label: 'CANCELADA', detail: `CARTA CANCELADA el ${fmt(r.cancelled_at.toISOString(), timezone, true)}: ${r.cancel_reason ?? ''}` } : undefined,
      });
      return { filename: `carta-${snapshot.folio}.pdf`, buffer };
    });
  }

  verify(code: string, meta: RequestMeta) {
    return this.db.system(meta, async (db) => {
      const { rows: [v] } = await db.query('SELECT * FROM public_verify_letter($1)', [code]);
      if (!v) throw new NotFoundException('No existe una carta con ese código');
      return { folio: v.folio, titulo: v.title, emitida: v.approved_at, status: v.status, firmante: v.signer_name, cedula: v.signer_license,
        paciente: v.patient_initials, clinica: v.clinic_name };
    });
  }

  // -------------------------------------------------------------------
  /** Datos administrativos para la plantilla, desde la relación del firmante con el paciente. */
  private async variables(db: Db, patientId: string, signerId: string) {
    const { rows: [a] } = await db.query(
      `SELECT ca.discipline, min(ca.started_on)::text AS inicio, max(ca.ended_on)::text AS fin, bool_or(ca.ended_on IS NULL) AS abierta,
              concat_ws(' ', p.first_name, p.last_name, p.second_last_name) AS paciente, p.birth_date,
              coalesce(pp.display_name, u.full_name) AS profesional, c.name AS clinica, c.timezone
         FROM care_assignments ca JOIN patients p ON p.id = ca.patient_id JOIN users u ON u.id = ca.professional_id
         LEFT JOIN professional_profiles pp ON pp.user_id = u.id JOIN clinics c ON c.id = ca.clinic_id
        WHERE ca.patient_id = $1 AND ca.professional_id = $2
        GROUP BY ca.discipline, p.id, pp.display_name, u.full_name, c.name, c.timezone
        ORDER BY bool_or(ca.ended_on IS NULL) DESC LIMIT 1`, [patientId, signerId]);
    if (!a) return null;
    const { rows: [s] } = await db.query(
      `SELECT count(*)::int AS n, (min(lower(period)) AT TIME ZONE $3)::date::text AS primera, (max(lower(period)) AT TIME ZONE $3)::date::text AS ultima
         FROM appointments WHERE patient_id = $1 AND professional_id = $2 AND status = 'ASISTIO'`, [patientId, signerId, a.timezone]);
    const { rows: [{ hoy }] } = await db.query(`SELECT current_date::text AS hoy`);
    return {
      paciente: a.paciente as string, profesional: a.profesional as string, clinica: a.clinica as string,
      tipo_atencion: a.discipline === 'PSIQUIATRIA' ? 'psiquiátrica' : 'psicológica',
      fecha_inicio: longDate(s.primera ?? a.inicio), ultima_sesion: longDate(s.ultima), sesiones: String(s.n),
      fecha_alta: a.abierta ? '[sin dato]' : longDate(a.fin), fecha: longDate(hoy),
    };
  }

  private encBody(id: string, body: string) {
    return this.crypto.encrypt(JSON.stringify({ body }), `letter:${id}`);
  }

  private open(r: LetterRow): { body: string; snapshot: LetterSnapshot | null; integra: boolean } {
    const json = this.crypto.decrypt(r.body_enc, `letter:${r.id}`);
    if (!r.approved_at) return { body: (JSON.parse(json) as { body: string }).body, snapshot: null, integra: true };
    const snapshot = JSON.parse(json) as LetterSnapshot;
    return { body: snapshot.body, snapshot, integra: sha256(json) === r.content_hash && snapshot.id === r.id && snapshot.folio === r.folio };
  }

  private async load(db: Db, id: string) {
    const { rows: [r] } = await db.query<LetterRow>(`${SELECT_LETTER} WHERE l.id = $1`, [id]);
    if (!r) throw new NotFoundException('Carta no encontrada');
    return r;
  }

  private summary(actor: Actor, r: LetterRow) {
    const dir = actor.roles.includes('DIRECCION');
    return {
      id: r.id, pacienteId: r.patient_id, paciente: r.paciente, tipo: r.kind, titulo: r.title, destinatario: r.addressee,
      status: r.status, folio: r.folio, firmante: r.firmante, firmanteId: r.signer_id, solicitante: r.solicitante,
      solicitada: r.requested_at, aprobada: r.approved_at, motivoRechazo: r.decision_reason,
      entrega: r.delivered_at ? { en: r.delivered_at, medio: r.delivery_method, a: r.delivered_to, por: r.entregada_por } : null,
      cancelada: r.cancelled_at ? { en: r.cancelled_at, motivo: r.cancel_reason } : null,
      acciones: {
        editar: r.status === 'SOLICITADA' && (r.signer_id === actor.userId || r.requested_by === actor.userId),
        aprobar: r.status === 'SOLICITADA' && r.signer_id === actor.userId,
        entregar: r.status === 'APROBADA' && isFrontDesk(actor),
        imprimir: !!r.approved_at,
        cancelar: r.status === 'SOLICITADA' ? r.requested_by === actor.userId || dir
          : ['APROBADA', 'ENTREGADA'].includes(r.status) && (r.signer_id === actor.userId || dir),
      },
    };
  }
}

/** Sustituye {{variable}}; las desconocidas quedan como «[sin dato]». */
export function render(template: string, vars: Record<string, string | undefined>) {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => vars[k] ?? '[sin dato]');
}

const SELECT_LETTER = `
  SELECT l.*, concat_ws(' ', p.first_name, p.last_name, p.second_last_name) AS paciente,
         coalesce(spp.display_name, su.full_name) AS firmante, coalesce(rpp.display_name, rq.full_name) AS solicitante, du.full_name AS entregada_por
    FROM letters l
    JOIN patients p ON p.id = l.patient_id
    JOIN users su ON su.id = l.signer_id LEFT JOIN professional_profiles spp ON spp.user_id = l.signer_id
    JOIN users rq ON rq.id = l.requested_by LEFT JOIN professional_profiles rpp ON rpp.user_id = l.requested_by
    LEFT JOIN users du ON du.id = l.delivered_by`;
