import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess } from '../clinical/clinical.service';
import { assertPsychiatryTeam } from './common';
import { endMedicationSchema, externalMedicationSchema } from './psychiatry.schemas';

/**
 * Medicamentos activos: capa compartida, la ve todo el equipo tratante (D5).
 * Un registro no se edita: para cambiar el esquema se suspende y se registra otro
 * (o se emite una receta nueva, que sustituye al del mismo fármaco).
 */
@Injectable()
export class MedicationsService {
  constructor(private readonly db: DbService) {}

  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query(
        `SELECT m.id, m.generic_name, m.brand_name, m.presentation, m.dose, m.route, m.frequency, m.controlled, m.source,
                m.prescription_id, rx.folio AS receta_folio, rx.status AS receta_status, m.external_prescriber, m.started_on, m.ended_on, m.status, m.status_reason,
                coalesce(pp.display_name, u.full_name) AS recetado_por, m.updated_at
           FROM patient_medications m
           LEFT JOIN prescriptions rx ON rx.id = m.prescription_id          -- la RLS oculta el folio a quien no lee recetas
           LEFT JOIN users u ON u.id = m.prescribed_by
           LEFT JOIN professional_profiles pp ON pp.user_id = m.prescribed_by
          WHERE m.patient_id = $1
          ORDER BY m.status <> 'ACTIVO', coalesce(m.ended_on, m.started_on) DESC, m.generic_name`, [patientId]);
      return { puedeEditar: acc.equipo && actor.roles.includes('PSIQUIATRIA'), medicamentos: rows };
    });
  }

  /** Medicamento indicado fuera de la clínica (otro médico, automedicación conocida). */
  addExternal(actor: Actor, patientId: string, input: z.infer<typeof externalMedicationSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await assertPsychiatryTeam(db, actor, patientId);
      const { rows: [dup] } = await db.query(
        `SELECT 1 FROM patient_medications WHERE patient_id = $1 AND status = 'ACTIVO' AND lower(generic_name) = lower($2)`,
        [patientId, input.genericName]);
      if (dup) throw new ConflictException(`${input.genericName} ya está en los medicamentos activos; suspéndelo antes de registrar otro esquema`);
      const { rows: [m] } = await db.query(
        `INSERT INTO patient_medications (clinic_id, patient_id, generic_name, brand_name, presentation, dose, route, frequency,
                                          controlled, source, external_prescriber, started_on, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, 'EXTERNO', $9, coalesce($10::date, current_date), app_user_id())
         RETURNING id`,
        [patientId, input.genericName, input.brandName ?? null, input.presentation ?? null, input.dose ?? null, input.route ?? null,
         input.frequency ?? null, input.controlled, input.externalPrescriber ?? null, input.startedOn ?? null]);
      return m;
    });
  }

  end(actor: Actor, id: string, input: z.infer<typeof endMedicationSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [m] } = await db.query<{ patient_id: string; status: string }>(
        'SELECT patient_id, status FROM patient_medications WHERE id = $1', [id]);
      if (!m) throw new NotFoundException('Medicamento no encontrado');
      await assertPsychiatryTeam(db, actor, m.patient_id);
      if (m.status !== 'ACTIVO') throw new ConflictException('El medicamento ya no está activo');
      await db.query(
        `UPDATE patient_medications SET status = $2, status_reason = $3, ended_on = current_date WHERE id = $1`,
        [id, input.status, input.reason ?? null]);
      return { ok: true };
    });
  }
}
