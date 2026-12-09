import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService, Db } from '../db/db.service';
import { AppointmentsService } from '../agenda/appointments.service';
import { formatDate, formatTime, normalizeMxPhone, renderTemplate } from '../common/mx';
import type { Actor, RequestMeta } from '../common/actor';

type Channel = 'WHATSAPP' | 'EMAIL';

export interface Recipient {
  kind: 'PACIENTE' | 'TUTOR';
  guardianId: string | null;
  name: string;
  phone: string | null;
  email: string | null;
}

@Injectable()
export class RemindersService {
  constructor(private readonly db: DbService, private readonly appointments: AppointmentsService) {}

  /**
   * Destinatarios válidos de una cita. Si el paciente es menor (D6), SOLO sus
   * tutores con "recibe recordatorios"; si es adulto, el propio paciente.
   */
  async recipients(db: Db, patientId: string): Promise<Recipient[]> {
    const { rows: [p] } = await db.query(
      `SELECT trim(concat_ws(' ', coalesce(preferred_name, first_name), last_name)) AS name, phone, email,
              patient_is_minor(birth_date) AS minor FROM patients WHERE id = $1`, [patientId]);
    if (!p.minor) return [{ kind: 'PACIENTE', guardianId: null, name: p.name, phone: p.phone, email: p.email }];
    const { rows } = await db.query(
      `SELECT id, full_name, phone, email FROM patient_guardians
        WHERE patient_id = $1 AND archived_at IS NULL AND receives_reminders ORDER BY created_at`, [patientId]);
    return rows.map((g) => ({ kind: 'TUTOR', guardianId: g.id, name: g.full_name, phone: g.phone, email: g.email }));
  }

  /** Citas de un día (hora local de la clínica) con sus destinatarios y recordatorios enviados. */
  pending(actor: Actor, date: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query('SELECT timezone FROM clinics WHERE id = app_clinic_id()');
      const { rows: appts } = await db.query(
        `SELECT a.id, lower(a.period) AS start, a.status, a.modality, a.patient_id,
                trim(concat_ws(' ', p.first_name, p.last_name)) AS paciente, coalesce(pp.display_name, u.full_name) AS profesional,
                coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'status', r.status, 'canal', r.channel,
                            'destinatario', r.recipient_name, 'enviado', r.sent_at, 'automatico', NOT r.is_manual,
                            'intentos', r.attempts, 'error', r.last_error, 'leido', r.read_at, 'respondido', r.responded_at) ORDER BY r.created_at)
                            FROM reminders r WHERE r.appointment_id = a.id), '[]') AS recordatorios
           FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = a.professional_id
           LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
          WHERE (lower(a.period) AT TIME ZONE $2)::date = $1::date AND a.status IN ('PROGRAMADA','CONFIRMADA')
          ORDER BY lower(a.period)`, [date, c.timezone]);
      for (const a of appts) {
        a.destinatarios = (await this.recipients(db, a.patient_id)).map((r) => ({
          tipo: r.kind, tutorId: r.guardianId, nombre: r.name,
          whatsapp: !!(r.phone && normalizeMxPhone(r.phone)), correo: !!r.email,
        }));
      }
      return appts;
    });
  }

  /**
   * Prepara un recordatorio manual: arma el mensaje con la plantilla, lo
   * registra como ENVIADO y devuelve el enlace (wa.me o mailto) para que
   * Recepción lo abra y lo mande con un clic.
   */
  send(actor: Actor, appointmentId: string, channel: Channel, guardianId: string | null, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const a = await this.appointments.get(db, appointmentId);
      if (!['PROGRAMADA', 'CONFIRMADA'].includes(a.status)) throw new BadRequestException('La cita no está vigente');
      const recipient = (await this.recipients(db, a.patient_id)).find((r) => (r.guardianId ?? null) === (guardianId ?? null));
      if (!recipient) {
        throw new BadRequestException(a.paciente_menor
          ? 'El paciente es menor: el recordatorio debe ir a un tutor que reciba recordatorios'
          : 'Destinatario no válido para esta cita');
      }
      const contact = channel === 'WHATSAPP' ? (recipient.phone && normalizeMxPhone(recipient.phone)) : recipient.email;
      if (!contact) throw new BadRequestException(channel === 'WHATSAPP' ? 'El destinatario no tiene un celular válido' : 'El destinatario no tiene correo');

      const { rows: [ctx] } = await db.query(
        `SELECT c.name AS clinic, c.timezone, t.body FROM clinics c
           LEFT JOIN message_templates t ON t.clinic_id = c.id AND t.code = 'RECORDATORIO_CITA' AND t.channel = $1 AND t.active
          WHERE c.id = app_clinic_id()`, [channel]);
      if (!ctx.body) throw new BadRequestException('No hay plantilla activa de recordatorio para este canal');
      const start = new Date(a.start);
      const { rows: [pt] } = await db.query(
        `SELECT trim(concat_ws(' ', coalesce(preferred_name, first_name), last_name)) AS name FROM patients WHERE id = $1`, [a.patient_id]);
      // Solo datos administrativos: nunca motivo de consulta ni datos clínicos.
      const message = renderTemplate(ctx.body, {
        destinatario: recipient.name, paciente: pt.name, profesional: a.profesional,
        fecha: formatDate(start, ctx.timezone), hora: formatTime(start, ctx.timezone),
        modalidad: a.modality === 'EN_LINEA' ? 'en línea' : `presencial${a.consultorio ? `, ${a.consultorio}` : ''}`,
        clinica: ctx.clinic,
      });
      const { rows: [r] } = await db.query(
        `INSERT INTO reminders (clinic_id, appointment_id, channel, recipient_kind, guardian_id, recipient_name,
            recipient_contact, message, is_manual, status, sent_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,'ENVIADO',now(),$9) RETURNING id`,
        [actor.clinicId, appointmentId, channel, recipient.kind, recipient.guardianId, recipient.name, contact, message, actor.userId]);
      const link = channel === 'WHATSAPP'
        ? `https://wa.me/${contact}?text=${encodeURIComponent(message)}`
        : `mailto:${contact}?subject=${encodeURIComponent(`Recordatorio de cita - ${ctx.clinic}`)}&body=${encodeURIComponent(message)}`;
      return { id: r.id, mensaje: message, enlace: link };
    });
  }

  /** Registra la respuesta. Confirmar o cancelar actualiza la cita automáticamente. */
  respond(actor: Actor, reminderId: string, status: 'CONFIRMADO' | 'CANCELADO_POR_PACIENTE' | 'SIN_RESPUESTA' | 'FALLIDO',
          note: string | undefined, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query(
        `UPDATE reminders SET status = $2, response_note = $3, responded_at = now(), updated_at = now()
          WHERE id = $1 RETURNING appointment_id`, [reminderId, status, note ?? null]);
      if (!r) throw new NotFoundException('Recordatorio no encontrado');
      const a = await this.appointments.get(db, r.appointment_id);
      if (status === 'CONFIRMADO' && a.status === 'PROGRAMADA') {
        await this.appointments.changeStatusTx(db, actor, r.appointment_id, 'CONFIRMADA', 'Confirmó por recordatorio');
      }
      if (status === 'CANCELADO_POR_PACIENTE' && ['PROGRAMADA', 'CONFIRMADA'].includes(a.status)) {
        await this.appointments.changeStatusTx(db, actor, r.appointment_id, 'CANCELO',
          `Canceló al responder el recordatorio${note ? `: ${note}` : ''}`);
      }
      return this.appointments.get(db, r.appointment_id);
    });
  }
}
