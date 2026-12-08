import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { isAdult } from '../common/mx';
import type { Actor, RequestMeta } from '../common/actor';
import type { CreatePatient, Guardian, UpdatePatient } from './patients.schemas';
import { z } from 'zod';
import { listPatientsSchema } from './patients.schemas';

const isFrontDesk = (a: Actor) => a.roles.includes('DIRECCION') || a.roles.includes('RECEPCION');

/** Base de acceso que se registra en la bitácora al consultar un paciente. */
export const accessBasis = (a: Actor, readOnly = false) =>
  a.roles.includes('DIRECCION') ? 'DIRECCION' : a.roles.includes('RECEPCION') ? 'RECEPCION'
    : readOnly ? 'EQUIPO_TRATANTE_ANTERIOR' : 'EQUIPO_TRATANTE';

const PATIENT_COLUMNS = `
  p.id, p.first_name, p.last_name, p.second_last_name, p.preferred_name, p.birth_date,
  patient_is_minor(p.birth_date) AS es_menor, p.sex, p.gender_identity, p.phone, p.email, p.address,
  p.emergency_contact_name, p.emergency_contact_phone, p.preferred_channel, p.global_status,
  p.curp_enc IS NOT NULL AS tiene_curp, p.created_at, p.updated_at,
  p.no_automatic_messages, p.blocked_at, p.retain_until,
  CASE WHEN app_is_front_desk() OR app_is_care_team(p.id) THEN 'EDICION' ELSE 'SOLO_LECTURA' END AS acceso`;

const ASSIGNMENTS_JSON = `
  coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id', ca.id, 'profesionalId', ca.professional_id, 'profesional', coalesce(pp.display_name, u.full_name),
      'disciplina', ca.discipline, 'principal', ca.is_primary, 'status', ca.status, 'desde', ca.started_on)
      ORDER BY ca.discipline, ca.started_on)
     FROM care_assignments ca JOIN users u ON u.id = ca.professional_id
     LEFT JOIN professional_profiles pp ON pp.user_id = ca.professional_id
    WHERE ca.patient_id = p.id AND ca.ended_on IS NULL), '[]') AS equipo_tratante`;

@Injectable()
export class PatientsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: CryptoService) {}

  list(actor: Actor, q: z.infer<typeof listPatientsSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      // RLS limita a los clínicos a su equipo tratante; aquí solo se filtra.
      const { rows } = await db.query(
        `SELECT ${PATIENT_COLUMNS}, ${ASSIGNMENTS_JSON}, count(*) OVER () AS total
           FROM patients p
          WHERE p.archived_at IS NULL
            AND ($1::text IS NULL OR to_tsvector('simple', coalesce(p.first_name,'') || ' ' || coalesce(p.last_name,'') || ' ' ||
                 coalesce(p.second_last_name,'') || ' ' || coalesce(p.preferred_name,''))
                 @@ plainto_tsquery('simple', $1) OR p.phone LIKE '%' || $1 || '%' OR p.curp_bidx = $6)
            AND ($2::patient_status IS NULL OR p.global_status = $2)
            AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM care_assignments ca
                   WHERE ca.patient_id = p.id AND ca.professional_id = $3 AND ca.ended_on IS NULL))
          ORDER BY p.last_name, p.first_name
          LIMIT $4 OFFSET $5`,
        [q.q || null, q.status ?? null, q.professionalId ?? null, q.limit, q.offset,
         q.q ? this.crypto.blindIndex(q.q, 'curp') : null]);
      return { total: Number(rows[0]?.total ?? 0), items: rows.map(({ total, ...r }) => r) };
    });
  }

  async get(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const patient = await this.load(db, id);
      await this.audit.log(db, { action: 'VIEW', entityType: 'patient', entityId: id, patientId: id,
        accessBasis: accessBasis(actor, patient.acceso === 'SOLO_LECTURA'), details: { seccion: 'administrativo' } });
      return patient;
    });
  }

  /** Para el informe de acceso ARCO: todos los datos administrativos, sin registrar consulta (la registra ARCO). */
  loadForReport(db: Db, id: string) { return this.load(db, id); }

  private async load(db: Db, id: string) {
    const { rows: [p] } = await db.query(
      `SELECT ${PATIENT_COLUMNS}, p.admin_notes, p.curp_enc, ${ASSIGNMENTS_JSON},
              coalesce((SELECT jsonb_agg(to_jsonb(g) - 'clinic_id' - 'patient_id' ORDER BY g.created_at)
                          FROM patient_guardians g WHERE g.patient_id = p.id AND g.archived_at IS NULL), '[]') AS tutores
         FROM patients p WHERE p.id = $1 AND p.archived_at IS NULL`, [id]);
    if (!p) throw new NotFoundException('Paciente no encontrado');
    const { curp_enc, ...rest } = p;
    return { ...rest, curp: curp_enc ? this.crypto.decrypt(curp_enc, `curp:${id}`) : null };
  }

  async create(actor: Actor, input: CreatePatient, meta: RequestMeta) {
    if (!isAdult(input.birthDate) && !input.guardians.length) {
      throw new BadRequestException('Un paciente menor de edad requiere al menos un tutor');
    }
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [p] } = await db.query(
        `INSERT INTO patients (clinic_id, first_name, last_name, second_last_name, preferred_name, birth_date, sex,
            gender_identity, phone, email, address, emergency_contact_name, emergency_contact_phone, preferred_channel,
            admin_notes, curp_bidx, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [actor.clinicId, input.firstName, input.lastName, input.secondLastName ?? null, input.preferredName ?? null,
         input.birthDate ?? null, input.sex ?? null, input.genderIdentity ?? null, input.phone ?? null, input.email ?? null,
         input.address ?? null, input.emergencyContactName ?? null, input.emergencyContactPhone ?? null,
         input.preferredChannel, input.adminNotes ?? null,
         input.curp ? this.crypto.blindIndex(input.curp, 'curp') : null, actor.userId]);
      if (input.curp) {
        await db.query('UPDATE patients SET curp_enc = $2 WHERE id = $1', [p.id, this.crypto.encrypt(input.curp, `curp:${p.id}`)]);
      }
      for (const g of input.guardians) await this.insertGuardian(db, actor, p.id, g);
      for (const prof of new Set(input.assignTo)) await this.insertAssignment(db, actor, p.id, prof, true);
      await db.query(
        `INSERT INTO patient_status_history (clinic_id, patient_id, to_status, reason, changed_by)
         VALUES ($1, $2, 'PENDIENTE_PRIMERA_VEZ', 'Alta en el sistema', $3)`, [actor.clinicId, p.id, actor.userId]);
      return this.load(db, p.id);
    });
  }

  async update(actor: Actor, id: string, input: UpdatePatient, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const current = await this.load(db, id);
      const cols: Record<string, string> = {
        firstName: 'first_name', lastName: 'last_name', secondLastName: 'second_last_name', preferredName: 'preferred_name',
        birthDate: 'birth_date', sex: 'sex', genderIdentity: 'gender_identity', phone: 'phone', email: 'email',
        address: 'address', emergencyContactName: 'emergency_contact_name', emergencyContactPhone: 'emergency_contact_phone',
        preferredChannel: 'preferred_channel', adminNotes: 'admin_notes',
      };
      const sets: string[] = [];
      const values: unknown[] = [id];
      for (const [key, col] of Object.entries(cols)) {
        const v = (input as Record<string, unknown>)[key];
        if (v === undefined) continue;
        if (v === null && ['firstName', 'lastName', 'preferredChannel'].includes(key)) {
          throw new BadRequestException(`El campo ${key} es obligatorio`);
        }
        values.push(v);
        sets.push(`${col} = $${values.length}`);
      }
      if (input.curp !== undefined) {
        values.push(input.curp ? this.crypto.encrypt(input.curp, `curp:${id}`) : null);
        sets.push(`curp_enc = $${values.length}`);
        values.push(input.curp ? this.crypto.blindIndex(input.curp, 'curp') : null);
        sets.push(`curp_bidx = $${values.length}`);
      }
      const birth = input.birthDate !== undefined ? input.birthDate : current.birth_date;
      if (!isAdult(birth) && !(current.tutores as unknown[]).length) {
        throw new BadRequestException('Un paciente menor de edad requiere al menos un tutor');
      }
      if (sets.length) await db.query(`UPDATE patients SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, values);
      return this.load(db, id);
    });
  }

  /** Lanza 403 si el actor solo tiene acceso de lectura (equipo tratante con alta). */
  async assertCanEdit(db: Db, id: string) {
    const current = await this.load(db, id);
    if (current.acceso === 'SOLO_LECTURA') {
      throw new ForbiddenException('El paciente fue dado de alta o de baja: su expediente es de solo lectura para ti');
    }
    return current;
  }

  /**
   * Status global. Un ALTA global cierra todas las asignaciones abiertas con
   * ALTA, de modo que todo el equipo tratante conserva acceso de solo lectura.
   */
  async changeStatus(actor: Actor, id: string, status: string, reason: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertCanEdit(db, id);
      const { rows: [p] } = await db.query('SELECT global_status FROM patients WHERE id = $1 FOR UPDATE', [id]);
      if (p.global_status === status) return this.load(db, id);
      if (status === 'ALTA') {
        const { rows: open } = await db.query(
          'SELECT id, professional_id, status FROM care_assignments WHERE patient_id = $1 AND ended_on IS NULL', [id]);
        if (!isFrontDesk(actor) && open.some((a) => a.professional_id !== actor.userId)) {
          throw new ConflictException('Otros profesionales siguen atendiendo al paciente: da de alta tu asignación o pide el alta global a Recepción');
        }
        for (const a of open) {
          await db.query(
            `INSERT INTO patient_status_history (clinic_id, patient_id, assignment_id, from_status, to_status, reason, changed_by)
             VALUES ($1,$2,$3,$4,'ALTA',$5,$6)`, [actor.clinicId, id, a.id, a.status, `Alta global: ${reason}`, actor.userId]);
          await db.query(
            `UPDATE care_assignments SET status = 'ALTA', ended_on = current_date, updated_at = now() WHERE id = $1`, [a.id]);
        }
      }
      await db.query('UPDATE patients SET global_status = $2, updated_at = now() WHERE id = $1', [id, status]);
      await db.query(
        `INSERT INTO patient_status_history (clinic_id, patient_id, from_status, to_status, reason, changed_by)
         VALUES ($1,$2,$3,$4,$5,$6)`, [actor.clinicId, id, p.global_status, status, reason, actor.userId]);
      return this.load(db, id);
    });
  }

  statusHistory(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT h.id, h.assignment_id, ca.discipline AS disciplina, coalesce(pp.display_name, pu.full_name) AS profesional,
              h.from_status, h.to_status, h.reason, h.changed_at, u.full_name AS cambiado_por
         FROM patient_status_history h JOIN users u ON u.id = h.changed_by
         LEFT JOIN care_assignments ca ON ca.id = h.assignment_id
         LEFT JOIN users pu ON pu.id = ca.professional_id
         LEFT JOIN professional_profiles pp ON pp.user_id = ca.professional_id
        WHERE h.patient_id = $1 ORDER BY h.changed_at DESC, h.id DESC`, [id])).rows);
  }

  // -------------------------------------------------------------- tutores
  private async insertGuardian(db: Db, actor: Actor, patientId: string, g: Guardian) {
    const { rows: [r] } = await db.query(
      `INSERT INTO patient_guardians (clinic_id, patient_id, full_name, relationship, phone, email,
          is_legal_representative, signs_consents, receives_reminders, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [actor.clinicId, patientId, g.fullName, g.relationship, g.phone ?? null, g.email ?? null,
       g.isLegalRepresentative, g.signsConsents, g.receivesReminders, actor.userId]);
    return r.id as string;
  }

  addGuardian(actor: Actor, patientId: string, g: Guardian, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.load(db, patientId);
      await this.insertGuardian(db, actor, patientId, g);
      return this.load(db, patientId);
    });
  }

  updateGuardian(actor: Actor, guardianId: string, g: Partial<Guardian>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query(
        `UPDATE patient_guardians SET full_name = coalesce($2, full_name), relationship = coalesce($3, relationship),
            phone = coalesce($4, phone), email = coalesce($5, email),
            is_legal_representative = coalesce($6, is_legal_representative), signs_consents = coalesce($7, signs_consents),
            receives_reminders = coalesce($8, receives_reminders), updated_at = now()
          WHERE id = $1 AND archived_at IS NULL RETURNING patient_id`,
        [guardianId, g.fullName ?? null, g.relationship ?? null, g.phone ?? null, g.email ?? null,
         g.isLegalRepresentative ?? null, g.signsConsents ?? null, g.receivesReminders ?? null]);
      if (!r) throw new NotFoundException('Tutor no encontrado');
      return this.load(db, r.patient_id);
    });
  }

  archiveGuardian(actor: Actor, guardianId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query(
        `SELECT g.patient_id, patient_is_minor(p.birth_date) AS minor,
                (SELECT count(*) FROM patient_guardians x WHERE x.patient_id = g.patient_id AND x.archived_at IS NULL) AS n
           FROM patient_guardians g JOIN patients p ON p.id = g.patient_id
          WHERE g.id = $1 AND g.archived_at IS NULL`, [guardianId]);
      if (!r) throw new NotFoundException('Tutor no encontrado');
      if (r.minor && Number(r.n) <= 1) throw new BadRequestException('Un paciente menor de edad debe conservar al menos un tutor');
      await db.query('UPDATE patient_guardians SET archived_at = now() WHERE id = $1', [guardianId]);
      return this.load(db, r.patient_id);
    });
  }

  // -------------------------------------------------------- equipo tratante
  /** Inserta una asignación. La disciplina sale del perfil profesional. Devuelve el id. */
  async insertAssignment(db: Db, actor: Actor, patientId: string, professionalId: string, isPrimary: boolean): Promise<string> {
    const { rows: [prof] } = await db.query(
      `SELECT pp.discipline FROM professional_profiles pp JOIN users u ON u.id = pp.user_id
        WHERE pp.user_id = $1 AND u.status = 'ACTIVO' AND u.archived_at IS NULL`, [professionalId]);
    if (!prof) throw new BadRequestException('El profesional no existe, está inactivo o no tiene perfil profesional');
    const { rows: [a] } = await db.query(
      `INSERT INTO care_assignments (clinic_id, patient_id, professional_id, discipline, is_primary, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [actor.clinicId, patientId, professionalId, prof.discipline, isPrimary, actor.userId]);
    await db.query(
      `INSERT INTO patient_status_history (clinic_id, patient_id, assignment_id, to_status, reason, changed_by)
       VALUES ($1,$2,$3,'ACTIVO','Asignación al equipo tratante',$4)`, [actor.clinicId, patientId, a.id, actor.userId]);
    return a.id;
  }

  addAssignment(actor: Actor, patientId: string, professionalId: string, isPrimary: boolean, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.load(db, patientId);
      await this.insertAssignment(db, actor, patientId, professionalId, isPrimary);
      return this.load(db, patientId);
    });
  }

  /**
   * Status por asignación. Recepción/Dirección cualquiera; el profesional
   * solo la suya (RLS + trigger de columnas). ALTA/BAJA cierran la asignación.
   */
  changeAssignmentStatus(actor: Actor, assignmentId: string, status: string, reason: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [a] } = await db.query(
        'SELECT patient_id, professional_id, status FROM care_assignments WHERE id = $1 AND ended_on IS NULL FOR UPDATE',
        [assignmentId]);
      if (!a || (!isFrontDesk(actor) && a.professional_id !== actor.userId)) {
        throw new NotFoundException('Asignación no encontrada');
      }
      if (a.status === status) return { ok: true };
      const closes = status === 'ALTA' || status === 'BAJA';
      // El historial va ANTES: si la asignación se cierra, el profesional deja de ser equipo tratante.
      await db.query(
        `INSERT INTO patient_status_history (clinic_id, patient_id, assignment_id, from_status, to_status, reason, changed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`, [actor.clinicId, a.patient_id, assignmentId, a.status, status, reason, actor.userId]);
      await db.query(
        `UPDATE care_assignments SET status = $2, ended_on = CASE WHEN $3 THEN current_date END, updated_at = now() WHERE id = $1`,
        [assignmentId, status, closes]);
      return { ok: true, asignacionCerrada: closes };
    });
  }
}
