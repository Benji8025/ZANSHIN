import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import type { Actor, RequestMeta } from '../common/actor';
import { READ_ONLY_MSG, sha256 } from '../psychiatry/common';
import { fmt } from '../psychiatry/pdf';
import { documentPdf } from './document-pdf';
import { render } from './letters.service';
import { CONSENT_KINDS, consentPreviewSchema, consentSignSchema, consentTemplateSchema, reasonSchema } from './documents.schemas';

const MAX_SIGNATURE_BYTES = 300 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const isFrontDesk = (a: Actor) => a.roles.includes('DIRECCION') || a.roles.includes('RECEPCION');

/** PNG de la firma: base64 o data URL, cabecera PNG real, tamaño acotado y dimensiones razonables. */
export function decodeSignature(input: string): Buffer {
  const b64 = input.replace(/^data:image\/png;base64,/, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) throw new BadRequestException('La firma no es una imagen válida');
  const data = Buffer.from(b64, 'base64');
  if (data.length > MAX_SIGNATURE_BYTES) throw new BadRequestException('La imagen de la firma es demasiado grande');
  if (data.length < 100 || !data.subarray(0, 8).equals(PNG) || data.toString('ascii', 12, 16) !== 'IHDR') {
    throw new BadRequestException('La firma debe ser una imagen PNG');
  }
  const w = data.readUInt32BE(16), h = data.readUInt32BE(20);
  if (w < 50 || h < 20 || w > 3000 || h > 2000) throw new BadRequestException('La firma tiene dimensiones no válidas');
  return data;
}

interface Signer { kind: 'PACIENTE' | 'TUTOR'; guardianId: string | null; name: string; enCalidad: string }

/**
 * Consentimientos informados (D6): firma autógrafa digitalizada del paciente o, si es menor,
 * de un tutor autorizado. El texto exacto firmado se guarda con su huella.
 */
@Injectable()
export class ConsentsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: CryptoService) {}

  // --- Plantillas (versionadas) ----------------------------------------
  templates(actor: Actor, all: boolean, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT t.id, t.kind, t.version, t.title, t.body, t.active, t.created_at, u.full_name AS creada_por,
              (SELECT count(*)::int FROM consents c WHERE c.template_id = t.id) AS firmas
         FROM consent_templates t LEFT JOIN users u ON u.id = t.created_by
        WHERE $1 OR t.active ORDER BY array_position($2::consent_kind[], t.kind), t.version DESC`, [all, CONSENT_KINDS])).rows);
  }

  /** Una versión firmada no cambia nunca: editar crea la versión siguiente y desactiva la anterior. */
  newVersion(actor: Actor, kind: string, input: z.infer<typeof consentTemplateSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [{ v }] } = await db.query<{ v: number }>(
        `SELECT coalesce(max(version), 0) + 1 AS v FROM consent_templates WHERE kind = $1`, [kind]);
      await db.query(`UPDATE consent_templates SET active = false WHERE kind = $1 AND active`, [kind]);
      const { rows: [t] } = await db.query(
        `INSERT INTO consent_templates (clinic_id, kind, version, title, body, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, app_user_id()) RETURNING id, version`, [kind, v, input.title, input.body]);
      return t;
    });
  }

  // --- Consentimientos del paciente --------------------------------------
  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const p = await this.patient(db, patientId);
      const { rows } = await db.query(
        `SELECT c.id, c.kind, c.title, t.version, c.signer_kind, c.signer_name, c.signed_at, c.status, c.revoked_at, c.revoke_reason,
                cu.full_name AS recabado_por, ru.full_name AS revocado_por, g.relationship
           FROM consents c JOIN consent_templates t ON t.id = c.template_id JOIN users cu ON cu.id = c.collected_by
           LEFT JOIN users ru ON ru.id = c.revoked_by LEFT JOIN patient_guardians g ON g.id = c.guardian_id
          WHERE c.patient_id = $1 ORDER BY c.signed_at DESC`, [patientId]);
      // Pendientes: aviso de privacidad siempre; tratamiento según las disciplinas que lo atienden hoy.
      const { rows: disc } = await db.query<{ discipline: string }>(
        `SELECT DISTINCT discipline FROM care_assignments WHERE patient_id = $1 AND ended_on IS NULL`, [patientId]);
      const needed = ['AVISO_PRIVACIDAD',
        ...disc.map((d) => d.discipline === 'PSIQUIATRIA' ? 'TRATAMIENTO_PSIQUIATRICO' : 'TRATAMIENTO_PSICOLOGICO')];
      const vigentes = new Set(rows.filter((r) => r.status === 'VIGENTE').map((r) => r.kind as string));
      const { rows: guardians } = await db.query(
        `SELECT id, full_name AS nombre, relationship AS parentesco FROM patient_guardians
          WHERE patient_id = $1 AND signs_consents AND archived_at IS NULL ORDER BY full_name`, [patientId]);
      return {
        menor: p.menor, tutores: guardians,
        pendientes: CONSENT_KINDS.filter((k) => needed.includes(k) && !vigentes.has(k)),
        consentimientos: rows.map((r) => ({
          id: r.id, tipo: r.kind, titulo: r.title, version: r.version, firmante: r.signer_name,
          firmaComo: r.signer_kind === 'TUTOR' ? (r.relationship ?? 'Tutor') : 'Paciente',
          firmado: r.signed_at, recabadoPor: r.recabado_por, status: r.status,
          revocado: r.revoked_at ? { en: r.revoked_at, por: r.revocado_por, motivo: r.revoke_reason } : null,
        })),
      };
    });
  }

  /** Texto exacto que se va a firmar, para mostrarlo antes de la firma. */
  preview(actor: Actor, patientId: string, input: z.infer<typeof consentPreviewSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertCanCollect(db, actor, patientId);
      const tpl = await this.activeTemplate(db, input.kind);
      const signer = await this.signer(db, patientId, input.signerKind, input.guardianId);
      return { templateId: tpl.id, version: tpl.version, titulo: tpl.title, texto: await this.renderBody(db, tpl.body, patientId, signer),
        firmante: signer.name };
    });
  }

  sign(actor: Actor, patientId: string, input: z.infer<typeof consentSignSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertCanCollect(db, actor, patientId);
      const tpl = await this.activeTemplate(db, input.kind);
      if (tpl.id !== input.templateId) {
        throw new ConflictException('El texto del consentimiento cambió mientras se firmaba; vuelve a mostrarlo y firma de nuevo');
      }
      const image = decodeSignature(input.signature);
      const signer = await this.signer(db, patientId, input.signerKind, input.guardianId);
      const body = await this.renderBody(db, tpl.body, patientId, signer);
      const id = randomUUID();
      const { rows: [{ now }] } = await db.query<{ now: Date }>('SELECT now()');
      const signatureSha = sha256(image);
      const documentHash = sha256(JSON.stringify({ id, templateId: tpl.id, version: tpl.version, title: tpl.title, body, patientId,
        signerKind: signer.kind, guardianId: signer.guardianId, signerName: signer.name, signedAt: now.toISOString(), signatureSha }));
      await db.query(
        `INSERT INTO consents (id, clinic_id, patient_id, template_id, kind, title, body, signer_kind, guardian_id, signer_name,
                               signature_enc, signature_sha256, document_hash, signed_at, collected_by)
         VALUES ($1, app_clinic_id(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, app_user_id())`,
        [id, patientId, tpl.id, input.kind, tpl.title, body, signer.kind, signer.guardianId, signer.name,
         this.crypto.encryptBuffer(image, `consent:${id}`), signatureSha, documentHash, now]);
      await this.audit.log(db, { action: 'CONSENT_SIGNED', entityType: 'consent', entityId: id, patientId,
        details: { tipo: input.kind, version: tpl.version, firmante: signer.kind, huella: documentHash } });
      return { id };
    });
  }

  revoke(actor: Actor, id: string, input: z.infer<typeof reasonSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query('SELECT patient_id, status, kind FROM consents WHERE id = $1', [id]);
      if (!c) throw new NotFoundException('Consentimiento no encontrado');
      if (c.status !== 'VIGENTE') throw new ConflictException('El consentimiento ya estaba revocado');
      await db.query(`UPDATE consents SET status = 'REVOCADO', revoked_at = now(), revoked_by = app_user_id(), revoke_reason = $2 WHERE id = $1`,
        [id, input.reason]);
      await this.audit.log(db, { action: 'CONSENT_REVOKED', entityType: 'consent', entityId: id, patientId: c.patient_id, details: { tipo: c.kind } });
      return { ok: true };
    });
  }

  pdf(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query(
        `SELECT c.*, t.version, cu.full_name AS recabado_por, g.relationship,
                cl.name AS clinic_name, cl.legal_name, cl.rfc, cl.address, cl.phone, cl.email, cl.timezone
           FROM consents c JOIN consent_templates t ON t.id = c.template_id JOIN users cu ON cu.id = c.collected_by
           LEFT JOIN patient_guardians g ON g.id = c.guardian_id JOIN clinics cl ON cl.id = c.clinic_id WHERE c.id = $1`, [id]);
      if (!c) throw new NotFoundException('Consentimiento no encontrado');
      const image = this.crypto.decryptBuffer(c.signature_enc, `consent:${id}`);
      const expected = sha256(JSON.stringify({ id, templateId: c.template_id, version: c.version, title: c.title, body: c.body,
        patientId: c.patient_id, signerKind: c.signer_kind, guardianId: c.guardian_id, signerName: c.signer_name,
        signedAt: (c.signed_at as Date).toISOString(), signatureSha: c.signature_sha256 }));
      if (sha256(image) !== c.signature_sha256 || expected !== c.document_hash) {
        throw new ConflictException('El consentimiento no coincide con su huella; no se puede imprimir. Avisa a Dirección.');
      }
      await this.audit.log(db, { action: 'CONSENT_PRINTED', entityType: 'consent', entityId: id, patientId: c.patient_id });
      const tz = c.timezone as string;
      const clinic = Object.fromEntries(Object.entries({ name: c.clinic_name, legalName: c.legal_name, rfc: c.rfc, address: c.address,
        phone: c.phone, email: c.email }).filter(([, v]) => v)) as { name: string };
      const buffer = await documentPdf({
        clinic, kindLabel: 'CONSENTIMIENTO', folio: String(c.version), folioPrefix: 'Texto versión ', dateText: fmt((c.signed_at as Date).toISOString(), tz),
        title: c.title, sections: [{ text: c.body }],
        signature: { kind: 'AUTOGRAFA', name: c.signer_name, image,
          caption: c.signer_kind === 'TUTOR' ? `${cap(c.relationship ?? 'tutor')} y representante legal` : 'Paciente',
          witness: `Recabó: ${c.recabado_por} · ${fmt((c.signed_at as Date).toISOString(), tz, true)}` },
        footerText: `Consentimiento ${id.slice(0, 8)} · Huella ${(c.document_hash as string).slice(0, 16)}`,
        cancelled: c.revoked_at ? { label: 'REVOCADO',
          detail: `CONSENTIMIENTO REVOCADO el ${fmt((c.revoked_at as Date).toISOString(), tz, true)}: ${c.revoke_reason ?? ''}` } : undefined,
      });
      return { filename: `consentimiento-${c.kind.toLowerCase()}-v${c.version}.pdf`, buffer };
    });
  }

  // -------------------------------------------------------------------
  private async patient(db: Db, patientId: string) {
    const { rows: [p] } = await db.query(
      `SELECT concat_ws(' ', first_name, last_name, second_last_name) AS nombre,
              coalesce(birth_date > current_date - interval '18 years', false) AS menor
         FROM patients WHERE id = $1`, [patientId]);
    if (!p) throw new NotFoundException('Paciente no encontrado');
    return p as { nombre: string; menor: boolean };
  }

  /** Recepción y Dirección recaban; del equipo clínico, solo el equipo tratante actual. */
  private async assertCanCollect(db: Db, actor: Actor, patientId: string) {
    await this.patient(db, patientId);   // 404 si no lo puede ver
    if (isFrontDesk(actor)) return;
    const { rows: [a] } = await db.query<{ equipo: boolean; anterior: boolean }>(
      'SELECT app_is_care_team($1) AS equipo, app_is_former_care_team($1) AS anterior', [patientId]);
    if (!a.equipo) throw new ForbiddenException(a.anterior ? READ_ONLY_MSG : 'No formas parte del equipo tratante de este paciente');
  }

  private async activeTemplate(db: Db, kind: string) {
    const { rows: [t] } = await db.query<{ id: string; version: number; title: string; body: string }>(
      'SELECT id, version, title, body FROM consent_templates WHERE kind = $1 AND active', [kind]);
    if (!t) throw new NotFoundException('No hay un texto vigente para ese consentimiento');
    return t;
  }

  private async signer(db: Db, patientId: string, kind: 'PACIENTE' | 'TUTOR', guardianId?: string): Promise<Signer> {
    const p = await this.patient(db, patientId);
    if (kind === 'PACIENTE') {
      if (p.menor) throw new BadRequestException('El paciente es menor de edad: firma su tutor');
      return { kind, guardianId: null, name: p.nombre, enCalidad: 'en mi calidad de paciente' };
    }
    const { rows: [g] } = await db.query(
      `SELECT full_name, relationship FROM patient_guardians WHERE id = $1 AND patient_id = $2 AND signs_consents AND archived_at IS NULL`,
      [guardianId, patientId]);
    if (!g) throw new BadRequestException('Ese tutor no está autorizado para firmar consentimientos de este paciente');
    return { kind, guardianId: guardianId!, name: g.full_name,
      enCalidad: `en mi calidad de ${String(g.relationship).toLowerCase()} y representante legal de ${p.nombre}` };
  }

  private async renderBody(db: Db, body: string, patientId: string, s: Signer) {
    const { rows: [c] } = await db.query('SELECT name, legal_name, address FROM clinics WHERE id = app_clinic_id()');
    const p = await this.patient(db, patientId);
    return render(body, { firmante: s.name, en_calidad: s.enCalidad, paciente: p.nombre, clinica: c.name,
      razon_social: c.legal_name ?? c.name, domicilio: c.address ?? '[sin dato]' });
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
