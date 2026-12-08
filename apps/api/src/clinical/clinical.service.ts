import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import type { Actor, RequestMeta } from '../common/actor';
import { createDiagnosisSchema, summaryDataSchema, SummaryData, updateDiagnosisSchema, updateSummarySchema } from './clinical.schemas';

const READ_ONLY_MSG = 'El paciente fue dado de alta o de baja: su expediente es de solo lectura para ti';

/** Base de acceso a datos clínicos, para la bitácora. */
export const clinicalBasis = (a: Actor, onTeam: boolean) =>
  onTeam ? 'EQUIPO_TRATANTE' : a.roles.includes('DIRECCION') ? 'DIRECCION' : 'EQUIPO_TRATANTE_ANTERIOR';

/**
 * Comprueba que el usuario puede ver al paciente en la capa clínica y si puede
 * escribir en ella. La RLS ya filtra; esto da 404/403 claros en vez de vacíos.
 */
export async function clinicalAccess(db: Db, patientId: string) {
  const { rows: [p] } = await db.query<{ nombre: string; equipo: boolean; anterior: boolean; direccion: boolean }>(
    `SELECT concat_ws(' ', p.first_name, p.last_name) AS nombre, app_is_care_team(p.id) AS equipo,
            app_is_former_care_team(p.id) AS anterior, app_is('DIRECCION') AS direccion
       FROM patients p WHERE p.id = $1 AND p.archived_at IS NULL`, [patientId]);
  if (!p || !(p.equipo || p.anterior || p.direccion)) throw new NotFoundException('Paciente no encontrado');
  return p;
}

@Injectable()
export class ClinicalService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: CryptoService) {}

  get(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows: [s] } = await db.query(
        `SELECT s.data_enc, s.risk_level, s.risk_updated_at, s.version, s.updated_at,
                (SELECT coalesce(pp.display_name, u.full_name) FROM users u LEFT JOIN professional_profiles pp ON pp.user_id = u.id WHERE u.id = s.updated_by) AS actualizado_por,
                (SELECT coalesce(pp.display_name, u.full_name) FROM users u LEFT JOIN professional_profiles pp ON pp.user_id = u.id WHERE u.id = s.risk_updated_by) AS riesgo_por
           FROM clinical_summaries s WHERE s.patient_id = $1`, [patientId]);
      const diagnoses = await this.diagnosesOf(db, patientId);
      await this.audit.log(db, { action: 'VIEW', entityType: 'clinical_summary', entityId: patientId, patientId,
        accessBasis: clinicalBasis(actor, acc.equipo), details: { seccion: 'clinico' } });
      return {
        acceso: acc.equipo || acc.direccion ? 'EDICION' : 'SOLO_LECTURA',
        ficha: s?.data_enc ? summaryDataSchema.parse(JSON.parse(this.crypto.decrypt(s.data_enc, `summary:${patientId}`))) : null,
        riesgo: s?.risk_level ?? 'SIN_RIESGO',
        riesgoActualizado: s?.risk_updated_at ? { en: s.risk_updated_at, por: s.riesgo_por } : null,
        version: s?.version ?? 0,
        actualizado: s ? { en: s.updated_at, por: s.actualizado_por } : null,
        diagnosticos: diagnoses,
      };
    });
  }

  update(actor: Actor, patientId: string, input: z.infer<typeof updateSummarySchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo && !acc.direccion) throw new ForbiddenException(READ_ONLY_MSG);
      const enc = this.crypto.encrypt(JSON.stringify(input.data satisfies SummaryData), `summary:${patientId}`);
      if (input.version === 0) {
        const { rowCount } = await db.query(
          `INSERT INTO clinical_summaries (patient_id, clinic_id, data_enc, risk_level, risk_updated_at, risk_updated_by, updated_by)
           VALUES ($1, app_clinic_id(), $2, $3,
                   CASE WHEN $3::risk_level <> 'SIN_RIESGO' THEN now() END,
                   CASE WHEN $3::risk_level <> 'SIN_RIESGO' THEN app_user_id() END, app_user_id())
           ON CONFLICT (patient_id) DO NOTHING`, [patientId, enc, input.riskLevel]);
        if (!rowCount) throw new ConflictException('Otra persona guardó la ficha mientras la editabas. Recarga para ver sus cambios.');
      } else {
        const { rowCount } = await db.query(
          `UPDATE clinical_summaries
              SET data_enc = $2,
                  risk_updated_at = CASE WHEN risk_level <> $3::risk_level THEN now() ELSE risk_updated_at END,
                  risk_updated_by = CASE WHEN risk_level <> $3::risk_level THEN app_user_id() ELSE risk_updated_by END,
                  risk_level = $3, version = version + 1, updated_by = app_user_id(), updated_at = now()
            WHERE patient_id = $1 AND version = $4`, [patientId, enc, input.riskLevel, input.version]);
        if (!rowCount) throw new ConflictException('Otra persona guardó la ficha mientras la editabas. Recarga para ver sus cambios.');
      }
      return { version: input.version + 1 };
    });
  }

  private async diagnosesOf(db: Db, patientId: string) {
    return (await db.query(
      `SELECT d.id, d.code, d.description, d.status, d.is_primary, d.diagnosed_on, d.resolved_on,
              coalesce(pp.display_name, u.full_name) AS diagnosticado_por, d.diagnosed_by
         FROM diagnoses d JOIN users u ON u.id = d.diagnosed_by LEFT JOIN professional_profiles pp ON pp.user_id = u.id
        WHERE d.patient_id = $1 AND d.archived_at IS NULL
        ORDER BY d.status IN ('RESUELTO','DESCARTADO'), d.is_primary DESC, d.diagnosed_on DESC`, [patientId])).rows;
  }

  addDiagnosis(actor: Actor, patientId: string, input: z.infer<typeof createDiagnosisSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo && !acc.direccion) throw new ForbiddenException(READ_ONLY_MSG);
      if (input.isPrimary) await db.query('UPDATE diagnoses SET is_primary = false, updated_at = now() WHERE patient_id = $1 AND is_primary', [patientId]);
      const { rows: [d] } = await db.query(
        `INSERT INTO diagnoses (clinic_id, patient_id, code, description, status, is_primary, diagnosed_on, diagnosed_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, $5, coalesce($6::date, current_date), app_user_id()) RETURNING id`,
        [patientId, input.code, input.description, input.status, input.isPrimary, input.diagnosedOn ?? null]);
      return d;
    });
  }

  updateDiagnosis(actor: Actor, id: string, input: z.infer<typeof updateDiagnosisSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [d] } = await db.query<{ patient_id: string }>('SELECT patient_id FROM diagnoses WHERE id = $1 AND archived_at IS NULL', [id]);
      if (!d) throw new NotFoundException('Diagnóstico no encontrado');
      const acc = await clinicalAccess(db, d.patient_id);
      if (!acc.equipo && !acc.direccion) throw new ForbiddenException(READ_ONLY_MSG);
      if (input.isPrimary) await db.query('UPDATE diagnoses SET is_primary = false WHERE patient_id = $1 AND is_primary AND id <> $2', [d.patient_id, id]);
      await db.query(
        `UPDATE diagnoses SET
           status = coalesce($2::diagnosis_status, status),
           is_primary = coalesce($3, is_primary),
           description = coalesce($4, description),
           resolved_on = CASE WHEN $2::diagnosis_status IN ('RESUELTO','DESCARTADO') THEN coalesce(resolved_on, current_date)
                              WHEN $2::diagnosis_status IS NOT NULL THEN NULL ELSE resolved_on END,
           updated_at = now()
         WHERE id = $1`, [id, input.status ?? null, input.isPrimary ?? null, input.description ?? null]);
      return { ok: true };
    });
  }
}
