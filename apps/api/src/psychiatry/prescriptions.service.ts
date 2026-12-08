import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess, clinicalBasis } from '../clinical/clinical.service';
import { assertPsychiatryTeam, documentParties, requireLicense, sha256 } from './common';
import { prescriptionPdf, RxSnapshot } from './pdf';
import { cancelSchema, createPrescriptionSchema } from './psychiatry.schemas';

interface RxRow {
  id: string; patient_id: string; prescriber_id: string; folio: string; status: 'EMITIDA' | 'CANCELADA';
  issued_at: Date; snapshot_enc: string; content_hash: string; has_controlled: boolean; verification_code: string;
  cancelled_at: Date | null; cancel_reason: string | null; cancelado_por: string | null;
}

@Injectable()
export class PrescriptionsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly notifications: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  verifyUrl(code: string) {
    return `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/verificar/${code}`;
  }

  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query<RxRow>(`${SELECT_RX} WHERE p.patient_id = $1 ORDER BY p.issued_at DESC`, [patientId]);
      await this.audit.log(db, { action: 'VIEW', entityType: 'prescriptions', entityId: patientId, patientId,
        accessBasis: clinicalBasis(actor, acc.equipo) });
      return {
        puedeEmitir: acc.equipo && actor.roles.includes('PSIQUIATRIA'),
        recetas: rows.map((r) => {
          const s = this.open(r);
          return { ...this.summary(r, s.snapshot), medicamentos: s.snapshot.items.map((i) => `${i.genericName} ${i.dose}, ${i.frequency}`) };
        }),
      };
    });
  }

  get(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      const acc = await clinicalAccess(db, r.patient_id);
      const { snapshot, integra } = this.open(r);
      await this.audit.log(db, { action: 'VIEW', entityType: 'prescription', entityId: id, patientId: r.patient_id,
        accessBasis: clinicalBasis(actor, acc.equipo) });
      return { ...this.summary(r, snapshot), integra, huella: r.content_hash, verificacion: this.verifyUrl(r.verification_code),
        puedeCancelar: r.status === 'EMITIDA' && (r.prescriber_id === actor.userId || actor.roles.includes('DIRECCION')),
        receta: snapshot };
    });
  }

  /**
   * Emite la receta: folio consecutivo, contenido cifrado con huella SHA-256 e
   * inmutable desde ese momento. Alimenta la lista de medicamentos activos.
   */
  create(actor: Actor, patientId: string, input: z.infer<typeof createPrescriptionSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await assertPsychiatryTeam(db, actor, patientId);
      const parties = await documentParties(db, patientId, actor.userId);
      requireLicense(parties.prescriber);
      const { rows: [{ folio }] } = await db.query<{ folio: string }>(`SELECT next_folio('RX') AS folio`);
      const id = randomUUID();
      const verificationCode = randomBytes(18).toString('base64url');
      const issuedAt = new Date();
      const snapshot: RxSnapshot = {
        v: 1, id, folio, issuedAt: issuedAt.toISOString(), verificationCode,
        clinic: parties.clinic, prescriber: parties.prescriber, patient: parties.patient,
        vitals: { weightKg: input.weightKg, heightCm: input.heightCm, bloodPressure: input.bloodPressure },
        allergies: input.allergies, diagnosis: input.diagnosis,
        items: input.items.map(({ addToActive: _, ...it }) => it),
        generalInstructions: input.generalInstructions,
      };
      const json = JSON.stringify(snapshot);
      const hash = sha256(json);
      await db.query(
        `INSERT INTO prescriptions (id, clinic_id, patient_id, prescriber_id, folio, issued_at, snapshot_enc, content_hash,
                                    has_controlled, verification_code, prescriber_name, prescriber_license, patient_initials)
         VALUES ($1, app_clinic_id(), $2, app_user_id(), $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, patientId, folio, issuedAt, this.crypto.encrypt(json, `prescription:${id}`), hash,
         input.items.some((i) => i.controlled !== 'NO'), verificationCode, parties.prescriber.name, parties.prescriber.license, parties.initials]);

      // Medicamentos activos: el nuevo esquema sustituye al anterior del mismo fármaco.
      const toActive = input.items.filter((i) => i.addToActive);
      if (toActive.length) {
        await db.query(
          `UPDATE patient_medications SET status = 'TERMINADO', ended_on = current_date, status_reason = $3
            WHERE patient_id = $1 AND status = 'ACTIVO' AND lower(generic_name) = ANY ($2::text[])`,
          [patientId, toActive.map((i) => i.genericName.toLowerCase()), `Sustituido por la receta ${folio}`]);
        for (const it of toActive) {
          await db.query(
            `INSERT INTO patient_medications (clinic_id, patient_id, generic_name, brand_name, presentation, dose, route, frequency,
                                              controlled, source, prescription_id, prescribed_by, created_by)
             VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, 'RECETA', $9, app_user_id(), app_user_id())`,
            [patientId, it.genericName, it.brandName ?? null, it.presentation, it.dose, it.route, it.frequency, it.controlled, id]);
        }
      }
      await this.audit.log(db, { action: 'PRESCRIPTION_ISSUED', entityType: 'prescription', entityId: id, patientId,
        accessBasis: 'EQUIPO_TRATANTE', details: { folio, huella: hash } });
      return { id, folio };
    });
  }

  /** PDF regenerado desde lo guardado: siempre el mismo documento (más el sello si se canceló). */
  pdf(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      const acc = await clinicalAccess(db, r.patient_id);
      const { snapshot, integra } = this.open(r);
      if (!integra) throw new ConflictException('La receta no coincide con su huella; no se puede imprimir. Avisa a Dirección.');
      const { rows: [{ timezone }] } = await db.query('SELECT timezone FROM clinics WHERE id = app_clinic_id()');
      await this.audit.log(db, { action: 'PRESCRIPTION_PRINTED', entityType: 'prescription', entityId: id, patientId: r.patient_id,
        accessBasis: clinicalBasis(actor, acc.equipo), details: { folio: r.folio } });
      const buffer = await prescriptionPdf(snapshot, {
        tz: timezone, verifyUrl: this.verifyUrl(r.verification_code), hash: r.content_hash,
        cancelled: r.cancelled_at ? { at: r.cancelled_at.toISOString(), reason: r.cancel_reason ?? '' } : undefined,
      });
      return { filename: `receta-${r.folio}.pdf`, buffer };
    });
  }

  /**
   * Cancelar conserva la receta y su folio. Si quien cancela puede cambiar los
   * medicamentos activos, los que salieron de esta receta se suspenden.
   */
  cancel(actor: Actor, id: string, input: z.infer<typeof cancelSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.status === 'CANCELADA') throw new ConflictException('La receta ya estaba cancelada');
      if (r.prescriber_id !== actor.userId && !actor.roles.includes('DIRECCION')) {
        throw new ForbiddenException('Solo quien emitió la receta o Dirección pueden cancelarla');
      }
      await db.query(
        `UPDATE prescriptions SET status = 'CANCELADA', cancelled_at = now(), cancelled_by = app_user_id(), cancel_reason = $2 WHERE id = $1`,
        [id, input.reason]);
      const { rows: [{ ok }] } = await db.query(`SELECT app_is('PSIQUIATRIA') AND app_is_care_team($1) AS ok`, [r.patient_id]);
      let pendientes = 0;
      if (ok) {
        await db.query(
          `UPDATE patient_medications SET status = 'SUSPENDIDO', ended_on = current_date, status_reason = $2
            WHERE prescription_id = $1 AND status = 'ACTIVO'`, [id, `Receta ${r.folio} cancelada: ${input.reason}`]);
      } else {
        pendientes = (await db.query(`SELECT 1 FROM patient_medications WHERE prescription_id = $1 AND status = 'ACTIVO'`, [id])).rowCount ?? 0;
      }
      if (r.prescriber_id !== actor.userId) {
        await this.notifications.notify(db, [r.prescriber_id], { kind: 'PRESCRIPTION_CANCELLED',
          title: `Dirección canceló tu receta ${r.folio}`, body: 'Revisa los medicamentos activos del paciente.',
          link: `/pacientes/${r.patient_id}?seccion=medicacion` });
      }
      await this.audit.log(db, { action: 'PRESCRIPTION_CANCELLED', entityType: 'prescription', entityId: id, patientId: r.patient_id,
        accessBasis: r.prescriber_id === actor.userId ? 'AUTOR' : 'DIRECCION', details: { folio: r.folio } });
      return { ok: true, medicamentosPorRevisar: pendientes };
    });
  }

  /** Verificación pública del QR: sin sesión, sin datos que identifiquen al paciente. */
  verify(code: string, meta: RequestMeta) {
    return this.db.system(meta, async (db) => {
      const { rows: [v] } = await db.query('SELECT * FROM public_verify_prescription($1)', [code]);
      if (!v) throw new NotFoundException('No existe una receta con ese código');
      return { folio: v.folio, emitida: v.issued_at, status: v.status, medico: v.prescriber_name, cedula: v.prescriber_license,
        paciente: v.patient_initials, clinica: v.clinic_name, controlada: v.has_controlled };
    });
  }

  // -------------------------------------------------------------------
  private async load(db: Db, id: string): Promise<RxRow> {
    const { rows: [r] } = await db.query<RxRow>(`${SELECT_RX} WHERE p.id = $1`, [id]);
    if (!r) throw new NotFoundException('Receta no encontrada');
    return r;
  }

  private open(r: RxRow) {
    const json = this.crypto.decrypt(r.snapshot_enc, `prescription:${r.id}`);
    const snapshot = JSON.parse(json) as RxSnapshot;
    return { snapshot, integra: sha256(json) === r.content_hash && snapshot.id === r.id && snapshot.folio === r.folio };
  }

  private summary(r: RxRow, s: RxSnapshot) {
    return { id: r.id, folio: r.folio, status: r.status, emitida: r.issued_at, medico: s.prescriber.name, medicoId: r.prescriber_id,
      controlada: r.has_controlled, diagnostico: s.diagnosis ?? null,
      cancelada: r.cancelled_at ? { en: r.cancelled_at, motivo: r.cancel_reason, por: r.cancelado_por } : null };
  }
}

const SELECT_RX = `
  SELECT p.*, coalesce(cpp.display_name, cu.full_name) AS cancelado_por
    FROM prescriptions p
    LEFT JOIN users cu ON cu.id = p.cancelled_by
    LEFT JOIN professional_profiles cpp ON cpp.user_id = p.cancelled_by`;
