import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { hasPermission } from '@clinica/permissions';
import { DbService, Db } from '../db/db.service';
import { PatientsService } from '../patients/patients.service';
import type { Actor, RequestMeta } from '../common/actor';
import { assertCanManageAgendaOf } from './schedules.controller';

export interface CreateAppointment {
  patientId: string;
  professionalId: string;
  serviceTypeId: string;
  start: string;
  durationMinutes?: number;
  modality: 'PRESENCIAL' | 'EN_LINEA';
  roomId?: string | null;
  adminNotes?: string;
  allowOutsideSchedule?: boolean;
}
export interface UpdateAppointment {
  start?: string;
  durationMinutes?: number;
  modality?: 'PRESENCIAL' | 'EN_LINEA';
  roomId?: string | null;
  adminNotes?: string | null;
  allowOutsideSchedule?: boolean;
}

const ACTIVE = ['PROGRAMADA', 'CONFIRMADA'];
/** Transiciones de status permitidas. Las finales solo se corrigen entre asistió/no asistió. */
const TRANSITIONS: Record<string, string[]> = {
  PROGRAMADA: ['CONFIRMADA', 'CANCELO', 'ASISTIO', 'NO_ASISTIO'],
  CONFIRMADA: ['PROGRAMADA', 'CANCELO', 'ASISTIO', 'NO_ASISTIO'],
  ASISTIO: ['NO_ASISTIO'],
  NO_ASISTIO: ['ASISTIO'],
  CANCELO: [],
};

export const APPOINTMENT_SELECT = `
  SELECT a.id, lower(a.period) AS start, upper(a.period) AS "end", a.status, a.modality,
         a.patient_id, trim(concat_ws(' ', p.first_name, p.last_name, p.second_last_name)) AS paciente,
         patient_is_minor(p.birth_date) AS paciente_menor, p.phone AS paciente_telefono,
         a.professional_id, coalesce(pp.display_name, u.full_name) AS profesional, pp.discipline AS disciplina,
         pp.calendar_color AS color, a.service_type_id, st.name AS servicio, a.room_id, r.name AS consultorio,
         a.admin_notes, a.cancel_reason, a.video_room IS NOT NULL AS video_sala, a.video_guest_hash IS NOT NULL AS video_enlace,
         (SELECT jsonb_build_object('status', rm.status, 'enviado', rm.sent_at, 'canal', rm.channel)
            FROM reminders rm WHERE rm.appointment_id = a.id ORDER BY rm.created_at DESC LIMIT 1) AS ultimo_recordatorio,
         CASE WHEN app_is_front_desk() THEN (SELECT jsonb_build_object('pct', d.pct, 'requerido', d.required, 'pagado', d.paid, 'paquete', d.by_package, 'aviso_horas', d.notice_hours)
                                               FROM appointment_deposit(a.id) d) END AS anticipo
    FROM appointments a
    JOIN patients p ON p.id = a.patient_id
    JOIN users u ON u.id = a.professional_id
    LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
    JOIN service_types st ON st.id = a.service_type_id
    LEFT JOIN rooms r ON r.id = a.room_id`;

/** Bloques de agenda: de hora en punto a hora en punto. La cita dura lo que el servicio (p. ej. 50 min) dentro del bloque. */
export const SLOT_MINUTES = 60;

@Injectable()
export class AppointmentsService {
  constructor(private readonly db: DbService, private readonly patients: PatientsService) {}

  list(actor: Actor, q: { from: string; to: string; professionalId?: string; patientId?: string; status?: string }, meta: RequestMeta) {
    if ((new Date(q.to).getTime() - new Date(q.from).getTime()) > 62 * 86400_000) {
      throw new BadRequestException('El rango máximo es de 62 días');
    }
    // RLS: cada profesional solo recibe SUS citas aunque pida otras.
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `${APPOINTMENT_SELECT}
        WHERE a.period && tstzrange($1, $2)
          AND ($3::uuid IS NULL OR a.professional_id = $3)
          AND ($4::uuid IS NULL OR a.patient_id = $4)
          AND ($5::appointment_status IS NULL OR a.status = $5)
        ORDER BY lower(a.period)`,
      [q.from, q.to, q.professionalId ?? null, q.patientId ?? null, q.status ?? null])).rows);
  }

  async get(db: Db, id: string) {
    const { rows: [a] } = await db.query(`${APPOINTMENT_SELECT} WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Cita no encontrada');
    return a;
  }

  private async clinicTz(db: Db): Promise<string> {
    return (await db.query('SELECT timezone FROM clinics WHERE id = app_clinic_id()')).rows[0].timezone;
  }

  /** ¿El intervalo cae dentro del horario laboral y fuera de bloqueos? */
  private async withinSchedule(db: Db, professionalId: string, start: Date, end: Date, modality: string): Promise<boolean> {
    const tz = await this.clinicTz(db);
    const { rows: [r] } = await db.query(
      `SELECT EXISTS (
         SELECT 1 FROM work_schedules ws
          WHERE ws.professional_id = $1 AND ws.archived_at IS NULL
            AND ws.weekday = extract(isodow FROM ($2::timestamptz AT TIME ZONE $4))
            AND ($2::timestamptz AT TIME ZONE $4)::date BETWEEN ws.valid_from AND coalesce(ws.valid_to, 'infinity'::date)
            AND ($2::timestamptz AT TIME ZONE $4)::time >= ws.start_time
            AND ($3::timestamptz AT TIME ZONE $4) <= (($2::timestamptz AT TIME ZONE $4)::date + ws.end_time)
            AND (ws.modality IS NULL OR ws.modality = $5::modality)
       ) AND NOT EXISTS (
         SELECT 1 FROM schedule_blocks b
          WHERE b.professional_id = $1 AND b.archived_at IS NULL AND b.period && tstzrange($2, $3)
       ) AS ok`,
      [professionalId, start, end, tz, modality]);
    return r.ok;
  }

  private async resolveService(db: Db, serviceTypeId: string, professionalId: string) {
    const { rows: [s] } = await db.query(
      `SELECT st.duration_minutes, st.discipline, st.active, pp.discipline AS prof_discipline
         FROM service_types st LEFT JOIN professional_profiles pp ON pp.user_id = $2 WHERE st.id = $1`,
      [serviceTypeId, professionalId]);
    if (!s || !s.active) throw new BadRequestException('Tipo de servicio no válido');
    if (!s.prof_discipline) throw new BadRequestException('El profesional no tiene perfil profesional');
    if (s.discipline !== s.prof_discipline) {
      throw new BadRequestException('El servicio no corresponde a la disciplina del profesional');
    }
    return s as { duration_minutes: number };
  }

  async create(actor: Actor, input: CreateAppointment, meta: RequestMeta) {
    assertCanManageAgendaOf(actor, input.professionalId);
    if (input.modality === 'PRESENCIAL' && !input.roomId) throw new BadRequestException('Las citas presenciales requieren consultorio');
    return this.db.asActor(actor, meta, async (db) => {
      const svc = await this.resolveService(db, input.serviceTypeId, input.professionalId);
      const start = new Date(input.start);
      const end = new Date(start.getTime() + (input.durationMinutes ?? svc.duration_minutes) * 60_000);
      if (!input.allowOutsideSchedule && !(await this.withinSchedule(db, input.professionalId, start, end, input.modality))) {
        throw new ConflictException({ message: 'La cita queda fuera del horario laboral o en un bloqueo', code: 'FUERA_DE_HORARIO' });
      }
      // Si el paciente aún no está asignado a ese profesional, Recepción lo asigna al agendar.
      const { rowCount: assigned } = await db.query(
        `SELECT 1 FROM care_assignments WHERE patient_id = $1 AND professional_id = $2 AND ended_on IS NULL
            AND status NOT IN ('ALTA','BAJA')`, [input.patientId, input.professionalId]);
      if (!assigned) {
        if (!hasPermission(actor.roles, 'assignments:manage')) {
          throw new ForbiddenException('Solo puedes agendar a pacientes de tu equipo tratante');
        }
        const { rowCount: exists } = await db.query('SELECT 1 FROM patients WHERE id = $1 AND archived_at IS NULL', [input.patientId]);
        if (!exists) throw new NotFoundException('Paciente no encontrado');
        await this.patients.insertAssignment(db, actor, input.patientId, input.professionalId, true);
      }
      const { rows: [a] } = await db.query(
        `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, room_id, period, modality, admin_notes, created_by)
         VALUES ($1,$2,$3,$4,$5,tstzrange($6,$7),$8,$9,$10) RETURNING id`,
        [actor.clinicId, input.patientId, input.professionalId, input.serviceTypeId,
         input.modality === 'PRESENCIAL' ? input.roomId : null, start, end, input.modality, input.adminNotes ?? null, actor.userId]);
      await db.query(
        `INSERT INTO appointment_status_history (clinic_id, appointment_id, to_status, reason, changed_by)
         VALUES ($1,$2,'PROGRAMADA','Cita creada',$3)`, [actor.clinicId, a.id, actor.userId]);
      return this.get(db, a.id);
    });
  }

  async update(actor: Actor, id: string, input: UpdateAppointment, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [cur] } = await db.query(
        `SELECT professional_id, service_type_id, status, modality, room_id, lower(period) AS start,
                extract(epoch FROM upper(period) - lower(period)) / 60 AS minutes
           FROM appointments WHERE id = $1 FOR UPDATE`, [id]);
      if (!cur) throw new NotFoundException('Cita no encontrada');
      assertCanManageAgendaOf(actor, cur.professional_id);
      if (!ACTIVE.includes(cur.status)) throw new ConflictException('Solo se modifican citas programadas o confirmadas');

      const modality = input.modality ?? cur.modality;
      const roomId = modality === 'EN_LINEA' ? null : (input.roomId !== undefined ? input.roomId : cur.room_id);
      if (modality === 'PRESENCIAL' && !roomId) throw new BadRequestException('Las citas presenciales requieren consultorio');
      const start = input.start ? new Date(input.start) : new Date(cur.start);
      const end = new Date(start.getTime() + (input.durationMinutes ?? Number(cur.minutes)) * 60_000);
      const timeChanged = start.getTime() !== new Date(cur.start).getTime() || input.durationMinutes !== undefined;
      if ((timeChanged || input.modality) && !input.allowOutsideSchedule
          && !(await this.withinSchedule(db, cur.professional_id, start, end, modality))) {
        throw new ConflictException({ message: 'La cita queda fuera del horario laboral o en un bloqueo', code: 'FUERA_DE_HORARIO' });
      }
      // Reprogramar invalida la confirmación previa.
      const newStatus = timeChanged && cur.status === 'CONFIRMADA' ? 'PROGRAMADA' : cur.status;
      await db.query(
        `UPDATE appointments SET period = tstzrange($2,$3), modality = $4, room_id = $5,
            admin_notes = CASE WHEN $6::boolean THEN $7 ELSE admin_notes END, status = $8, updated_at = now()
          WHERE id = $1`,
        [id, start, end, modality, roomId, input.adminNotes !== undefined, input.adminNotes ?? null, newStatus]);
      if (timeChanged) {
        await db.query(
          `INSERT INTO appointment_status_history (clinic_id, appointment_id, from_status, to_status, reason, changed_by)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [actor.clinicId, id, cur.status, newStatus, `Reprogramada (antes: ${new Date(cur.start).toISOString()})`, actor.userId]);
      }
      return this.get(db, id);
    });
  }

  /** Cambia el status de la cita dentro de una transacción ya abierta (lo reutilizan los recordatorios). */
  async changeStatusTx(db: Db, actor: Actor, id: string, status: string, reason?: string, opts: { keepDeposit?: boolean } = {}) {
    const { rows: [cur] } = await db.query(
      'SELECT professional_id, patient_id, status FROM appointments WHERE id = $1 FOR UPDATE', [id]);
    if (!cur) throw new NotFoundException('Cita no encontrada');
    assertCanManageAgendaOf(actor, cur.professional_id);
    if (cur.status === status) return;
    if (!TRANSITIONS[cur.status].includes(status)) {
      throw new ConflictException(`No se puede pasar de ${cur.status} a ${status}`);
    }
    if (status === 'CANCELO' && !reason) throw new BadRequestException('Indica el motivo de la cancelación');
    // Solo Recepción o Dirección perdonan la retención del anticipo (la base la aplica al cancelar tarde).
    const keep = status === 'CANCELO' && !!opts.keepDeposit;
    if (keep && !hasPermission(actor.roles, 'agenda:manage_all')) throw new ForbiddenException('Solo Recepción o Dirección deciden sobre el anticipo');
    if (keep) await db.query(`SELECT set_config('app.deposit_waive', 'on', true)`);
    await db.query(
      `UPDATE appointments SET status = $2::appointment_status,
          cancel_reason = CASE WHEN $2::appointment_status = 'CANCELO' THEN $3 ELSE cancel_reason END,
          updated_at = now() WHERE id = $1`, [id, status, reason ?? null]);
    if (keep) await db.query(`SELECT set_config('app.deposit_waive', 'off', true)`);
    await db.query(
      `INSERT INTO appointment_status_history (clinic_id, appointment_id, from_status, to_status, reason, changed_by)
       VALUES ($1,$2,$3,$4,$5,$6)`, [actor.clinicId, id, cur.status, status,
        keep ? `${reason} · Urgencia o emergencia: el anticipo se abona a la siguiente cita`.slice(0, 500) : reason ?? null, actor.userId]);
    // Primera asistencia: el paciente pasa de "pendiente de primera vez" a "activo".
    if (status === 'ASISTIO') {
      const { rows: [p] } = await db.query(
        `UPDATE patients SET global_status = 'ACTIVO', updated_at = now()
          WHERE id = $1 AND global_status = 'PENDIENTE_PRIMERA_VEZ' RETURNING id`, [cur.patient_id]);
      if (p) {
        await db.query(
          `INSERT INTO patient_status_history (clinic_id, patient_id, from_status, to_status, reason, changed_by)
           VALUES ($1,$2,'PENDIENTE_PRIMERA_VEZ','ACTIVO','Asistió a su primera cita',$3)`,
          [actor.clinicId, cur.patient_id, actor.userId]);
      }
    }
  }

  changeStatus(actor: Actor, id: string, status: string, reason: string | undefined, meta: RequestMeta, opts: { keepDeposit?: boolean } = {}) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.changeStatusTx(db, actor, id, status, reason, opts);
      return this.get(db, id);
    });
  }

  history(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.get(db, id);
      return (await db.query(
        `SELECT h.from_status, h.to_status, h.reason, h.changed_at, u.full_name AS cambiado_por
           FROM appointment_status_history h JOIN users u ON u.id = h.changed_by
          WHERE h.appointment_id = $1 ORDER BY h.id`, [id])).rows;
    });
  }

  /** Huecos libres de un profesional en una fecha local para un servicio. */
  availability(actor: Actor, q: { professionalId: string; date: string; serviceTypeId: string }, meta: RequestMeta) {
    if (!hasPermission(actor.roles, 'agenda:read_all') && q.professionalId !== actor.userId) {
      throw new ForbiddenException('Solo puedes consultar tu propia disponibilidad');
    }
    return this.db.asActor(actor, meta, async (db) => {
      const svc = await this.resolveService(db, q.serviceTypeId, q.professionalId);
      const tz = await this.clinicTz(db);
      const { rows } = await db.query(
        `WITH win AS (
           -- Los espacios empiezan en hora en punto (hora local): una jornada que empieza
           -- a las 09:30 ofrece su primer espacio a las 10:00.
           SELECT ws.modality, ws.room_id,
                  date_trunc('hour', ($2::date + ws.start_time) + interval '1 hour' - interval '1 microsecond') AT TIME ZONE $4 AS w_start,
                  ($2::date + ws.end_time) AT TIME ZONE $4 AS w_end
             FROM work_schedules ws
            WHERE ws.professional_id = $1 AND ws.archived_at IS NULL
              AND ws.weekday = extract(isodow FROM $2::date)
              AND $2::date BETWEEN ws.valid_from AND coalesce(ws.valid_to, 'infinity'::date)
         ), slots AS (
           SELECT s AS start, s + make_interval(mins => $3) AS "end", win.modality, win.room_id
             FROM win, generate_series(win.w_start, win.w_end - make_interval(mins => $3), make_interval(mins => $5)) s
         )
         SELECT s.start, s."end", s.modality, s.room_id
           FROM slots s
          WHERE s.start > now()
            AND NOT EXISTS (SELECT 1 FROM schedule_blocks b WHERE b.professional_id = $1 AND b.archived_at IS NULL
                              AND b.period && tstzrange(s.start, s."end"))
            AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.professional_id = $1
                              AND a.status IN ('PROGRAMADA','CONFIRMADA','ASISTIO') AND a.period && tstzrange(s.start, s."end"))
          ORDER BY s.start`,
        [q.professionalId, q.date, svc.duration_minutes, tz, SLOT_MINUTES]);
      return rows;
    });
  }
}
