import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException,
  OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AppointmentsService } from '../agenda/appointments.service';
import { RemindersService, Recipient } from './reminders.service';
import { MessagingService, SendError } from '../messaging/messaging.service';
import { formatDate, formatTime, normalizeMxPhone, renderTemplate } from '../common/mx';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const MAX_ATTEMPTS = 3;
const SYSTEM_META: RequestMeta = { ip: undefined, userAgent: 'recordatorios-automaticos', requestId: undefined } as unknown as RequestMeta;

/** Actor «Sistema» de una clínica: actúa con permisos de Recepción y queda en la bitácora como «Sistema (automático)». */
const systemActor = (clinicId: string, userId: string): Actor =>
  ({ userId, clinicId, roles: ['RECEPCION'], sessionId: '', mfaVerified: true, mustChangePassword: false }) as Actor;

type Channel = 'WHATSAPP' | 'EMAIL';

/**
 * Recordatorios automáticos (Fase 5c):
 *  1. Encola un recordatorio por destinatario para las citas que empiezan dentro de las próximas N horas
 *     (N lo define Dirección), salvo que Recepción ya haya mandado uno a mano.
 *  2. Los envía por el canal preferido del paciente (WhatsApp o correo), con reintentos.
 *  3. El destinatario confirma o cancela desde el enlace o con los botones de WhatsApp.
 * Corre dentro de la API cada REMINDER_INTERVAL_SECONDS; `FOR UPDATE SKIP LOCKED` permite varias instancias.
 */
@Injectable()
export class AutoRemindersService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Recordatorios');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly notifications: NotificationsService,
    private readonly appointments: AppointmentsService,
    private readonly reminders: RemindersService,
    private readonly messaging: MessagingService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (this.config.REMINDER_WORKER === 'off') return;
    this.timer = setInterval(() => void this.tick(), this.config.REMINDER_INTERVAL_SECONDS * 1000);
    this.timer.unref();
    setTimeout(() => void this.tick(), 5_000).unref();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  confirmUrl(token: string) { return `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/confirmar/${token}`; }

  /** Una vuelta completa: encolar y enviar en todas las clínicas que lo tienen activo. */
  async tick(now = new Date()) {
    if (this.running) return { queued: 0, sent: 0, failed: 0 };
    this.running = true;
    const total = { queued: 0, sent: 0, failed: 0 };
    try {
      const clinics = await this.db.system(SYSTEM_META, async (db) => (await db.query('SELECT * FROM worker_reminder_clinics()')).rows);
      for (const c of clinics) {
        const actor = systemActor(c.clinic_id, c.sys_user);
        try {
          total.queued += await this.db.asActor(actor, SYSTEM_META, (db) => this.enqueue(db, actor, now));
          const r = await this.db.asActor(actor, SYSTEM_META, (db) => this.sendDue(db, now));
          total.sent += r.sent; total.failed += r.failed;
        } catch (e) {
          this.logger.error(`Clínica ${c.clinic_id}: ${(e as Error).message}`);
        }
      }
    } finally { this.running = false; }
    return total;
  }

  private async enqueue(db: Db, actor: Actor, now: Date) {
    const { rows: [cl] } = await db.query(`SELECT name, timezone, reminder_hours_before AS h FROM clinics WHERE id = app_clinic_id()`);
    const { rows: due } = await db.query(
      `SELECT a.id, a.patient_id, a.modality, lower(a.period) AS start, a.video_room, rm.name AS consultorio,
              coalesce(pp.display_name, u.full_name) AS profesional, p.preferred_channel,
              trim(concat_ws(' ', coalesce(p.preferred_name, p.first_name), p.last_name)) AS paciente
         FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = a.professional_id
         LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id LEFT JOIN rooms rm ON rm.id = a.room_id
        WHERE a.clinic_id = app_clinic_id() AND a.status IN ('PROGRAMADA', 'CONFIRMADA')
          -- oposición (ARCO) o expediente bloqueado: sin mensajes automáticos
          AND NOT p.no_automatic_messages AND p.blocked_at IS NULL
          AND lower(a.period) > $1::timestamptz + interval '30 minutes'
          AND lower(a.period) <= $1::timestamptz + make_interval(hours => $2)
          -- ni automático previo ni uno manual reciente de Recepción
          AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.appointment_id = a.id AND (NOT r.is_manual OR r.created_at > $1::timestamptz - interval '3 days'))
        ORDER BY lower(a.period) LIMIT 200`, [now, cl.h]);
    let n = 0;
    const tpl = Object.fromEntries((await db.query(
      `SELECT channel, body FROM message_templates WHERE code = 'RECORDATORIO_CITA' AND active`)).rows.map((t) => [t.channel, t.body]));
    for (const a of due) {
      if (a.modality === 'EN_LINEA' && !a.video_room) {
        await db.query(`UPDATE appointments SET video_room = $2 WHERE id = $1 AND video_room IS NULL`,
          [a.id, `zs-${randomBytes(15).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x')}`]);
      }
      for (const r of await this.reminders.recipients(db, a.patient_id)) {
        const channel = this.pickChannel(a.preferred_channel, r);
        const token = randomBytes(24).toString('base64url');
        const contact = channel === 'WHATSAPP' ? normalizeMxPhone(r.phone ?? '') : channel === 'EMAIL' ? r.email : null;
        const vars = {
          destinatario: r.name, paciente: a.paciente, profesional: a.profesional, clinica: cl.name,
          fecha: formatDate(new Date(a.start), cl.timezone), hora: formatTime(new Date(a.start), cl.timezone),
          modalidad: a.modality === 'EN_LINEA' ? 'en línea' : `presencial${a.consultorio ? `, ${a.consultorio}` : ''}`,
          // El enlace se inserta al enviar: en la base solo queda el marcador (el código va cifrado aparte).
          enlace_confirmacion: '{{enlace_confirmacion}}',
        };
        const message = this.compose(tpl[channel ?? 'EMAIL'] ?? tpl.EMAIL ?? '', vars, a.modality === 'EN_LINEA');
        const { rows: [ins] } = await db.query(
          `INSERT INTO reminders (clinic_id, appointment_id, channel, recipient_kind, guardian_id, recipient_name, recipient_contact, message,
              is_manual, status, next_attempt_at, last_error, response_token_hash, created_by)
           VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, false, $8, now(), $9, $10, app_user_id())
           ON CONFLICT DO NOTHING RETURNING id`,
          [a.id, channel ?? (a.preferred_channel === 'EMAIL' ? 'EMAIL' : 'WHATSAPP'), r.kind, r.guardianId, r.name, contact ?? '—', message,
           contact ? 'PENDIENTE' : 'FALLIDO', contact ? null : 'Sin celular válido ni correo: avísale por teléfono', hash(token)]);
        if (!ins) continue;
        await db.query(`UPDATE reminders SET response_token_enc = $2 WHERE id = $1`, [ins.id, this.crypto.encrypt(token, `reminder:${ins.id}`)]);
        if (!contact) await this.notifyFailure(db, a.id, r.name);
        n++;
      }
    }
    return n;
  }

  /** Canal preferido si hay dato; si no, el otro. SMS y llamada no se automatizan: se usa WhatsApp o correo. */
  private pickChannel(pref: string, r: Recipient): Channel | null {
    const wa = !!(r.phone && normalizeMxPhone(r.phone)), mail = !!r.email;
    const enabled = this.messaging.channels();
    const order: Channel[] = pref === 'EMAIL' ? ['EMAIL', 'WHATSAPP'] : ['WHATSAPP', 'EMAIL'];
    return order.find((c) => enabled[c] && (c === 'WHATSAPP' ? wa : mail)) ?? null;
  }

  /** La plantilla de la clínica más los enlaces, si la plantilla no los incluye. */
  private compose(body: string, vars: Record<string, string>, online: boolean) {
    let text = renderTemplate(body, vars).replace(/¿Nos confirmas[^?]*\?|Por favor confirma[^.]*\./g, '').trim();
    if (!body.includes('{{enlace_confirmacion}}')) {
      text += '\n\nConfirma o avisa si no podrás asistir aquí: {{enlace_confirmacion}}';
    }
    if (online) text += '\nEn esa misma página encontrarás el botón para entrar a tu consulta en línea.';
    return text;
  }

  private async sendDue(db: Db, now: Date) {
    const { rows } = await db.query(
      `SELECT r.id, r.channel, r.recipient_contact, r.recipient_name, r.message, r.attempts, r.response_token_enc, a.status AS appt_status,
              a.patient_id, a.id AS appointment_id, lower(a.period) AS start, a.modality, rm.name AS consultorio,
              trim(concat_ws(' ', coalesce(p.preferred_name, p.first_name), p.last_name)) AS paciente,
              coalesce(pp.display_name, u.full_name) AS profesional, c.name AS clinica, c.timezone
         FROM reminders r JOIN appointments a ON a.id = r.appointment_id JOIN patients p ON p.id = a.patient_id
         JOIN users u ON u.id = a.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
         LEFT JOIN rooms rm ON rm.id = a.room_id JOIN clinics c ON c.id = r.clinic_id
        WHERE r.clinic_id = app_clinic_id() AND r.status = 'PENDIENTE' AND NOT r.is_manual AND r.next_attempt_at <= greatest($1::timestamptz, now())
        ORDER BY r.next_attempt_at LIMIT 50 FOR UPDATE OF r SKIP LOCKED`, [now]);
    let sent = 0, failed = 0;
    for (const r of rows) {
      if (!['PROGRAMADA', 'CONFIRMADA'].includes(r.appt_status) || new Date(r.start) <= now) {
        await db.query(`UPDATE reminders SET status = 'FALLIDO', last_error = 'La cita ya no estaba vigente al enviar', updated_at = now() WHERE id = $1`, [r.id]);
        continue;
      }
      const token = this.crypto.decrypt(r.response_token_enc, `reminder:${r.id}`);
      const start = new Date(r.start);
      try {
        const res = await this.messaging.send({
          channel: r.channel, to: r.recipient_contact, subject: `Recordatorio de cita · ${r.clinica}`,
          text: r.message.replaceAll('{{enlace_confirmacion}}', this.confirmUrl(token)), linkSuffix: token,
          params: [r.recipient_name, r.paciente, r.profesional, formatDate(start, r.timezone), formatTime(start, r.timezone),
            r.modality === 'EN_LINEA' ? 'en línea' : `presencial${r.consultorio ? `, ${r.consultorio}` : ''}`, r.clinica],
        });
        await db.query(
          `UPDATE reminders SET status = 'ENVIADO', sent_at = now(), provider_message_id = $2, attempts = attempts + 1, last_error = NULL,
                  next_attempt_at = NULL, updated_at = now() WHERE id = $1`, [r.id, res.providerId]);
        sent++;
      } catch (e) {
        const err = e instanceof SendError ? e : new SendError((e as Error).message);
        const attempts = r.attempts + 1;
        const final = err.permanent || attempts >= MAX_ATTEMPTS;
        await db.query(
          `UPDATE reminders SET attempts = $2, last_error = $3, status = $4::reminder_status,
                  next_attempt_at = CASE WHEN $4::reminder_status = 'PENDIENTE' THEN now() + make_interval(mins => $5) END, updated_at = now()
            WHERE id = $1`, [r.id, attempts, err.message.slice(0, 500), final ? 'FALLIDO' : 'PENDIENTE', 5 * 2 ** attempts]);
        if (final) { failed++; await this.notifyFailure(db, r.appointment_id, r.recipient_name); }
      }
    }
    return { sent, failed };
  }

  private notifyFailure(db: Db, appointmentId: string, name: string) {
    return this.notifications.notifyRole(db, 'RECEPCION', {
      kind: 'REMINDER_FAILED', title: 'Un recordatorio automático no se pudo enviar',
      body: `Destinatario: ${name}. Revisa sus datos de contacto y avísale por otro medio.`, link: `/recordatorios?cita=${appointmentId}`,
    });
  }

  // --- Respuesta del paciente --------------------------------------------
  private async byToken(db: Db, token: string) {
    const { rows: [r] } = await db.query(`SELECT * FROM public_reminder($1)`, [hash(token)]);
    if (!r) throw new NotFoundException('El enlace no es válido.');
    return r;
  }

  /** Página pública: datos de la cita (sin datos clínicos) y si aún puede responder. */
  publicView(token: string, m: RequestMeta) {
    return this.db.system(m, async (db) => {
      const r = await this.byToken(db, token);
      const open = ['PROGRAMADA', 'CONFIRMADA'].includes(r.appointment_status) && new Date(r.starts_at) > new Date();
      // Al confirmar se pide el anticipo (por defecto 50 %), salvo que un paquete cubra la sesión.
      const { rows: [d] } = open
        ? await db.query(`SELECT required, paid, pct, instructions, notice_hours FROM appointment_deposit($1)`, [r.appointment_id])
        : { rows: [] as Record<string, unknown>[] };
      const missing = d ? Math.max(0, Number(d.required) - Number(d.paid)) : 0;
      return {
        // Qué pasa con lo ya pagado si cancela: con tiempo se abona a la siguiente cita; tarde, se retiene como multa.
        depositPolicy: d && Number(d.paid) > 0 ? { paid: Number(d.paid), noticeHours: d.notice_hours,
          late: new Date(r.starts_at).getTime() - Date.now() < d.notice_hours * 3600_000 } : null,
        noticeHours: d?.notice_hours ?? null,
        deposit: missing > 0 ? { pct: d.pct, amount: missing, total: Number(d.required), paid: Number(d.paid), instructions: d.instructions ?? null } : null,
        clinic: r.clinic_name, professional: r.professional_name, recipient: String(r.recipient_name ?? '').split(' ')[0], startsAt: r.starts_at, timezone: r.timezone,
        modality: r.modality, room: r.room_name, appointmentStatus: r.appointment_status, response: r.reminder_status,
        canConfirm: open && r.appointment_status === 'PROGRAMADA', canCancel: open,
        video: r.modality === 'EN_LINEA' && ['PROGRAMADA', 'CONFIRMADA', 'ASISTIO'].includes(r.appointment_status),
      };
    });
  }

  respondPublic(token: string, answer: 'CONFIRMAR' | 'CANCELAR', m: RequestMeta, via = 'ENLACE') {
    return this.db.system(m, async (sdb) => this.byToken(sdb, token))
      .then((r) => this.applyAnswer(r, answer, m, via))
      .then(() => this.publicView(token, m));
  }

  private applyAnswer(r: { reminder_id: string; clinic_id: string; sys_user: string; appointment_id: string; patient_id: string },
    answer: 'CONFIRMAR' | 'CANCELAR', m: RequestMeta, via: string) {
    const actor = systemActor(r.clinic_id, r.sys_user);
    return this.db.asActor(actor, m, async (db) => {
      const { rows: [a] } = await db.query(
        `SELECT status, lower(period) AS start, professional_id FROM appointments WHERE id = $1 FOR UPDATE`, [r.appointment_id]);
      if (!['PROGRAMADA', 'CONFIRMADA'].includes(a.status) || new Date(a.start) <= new Date()) {
        throw new ConflictException('Esta cita ya no se puede confirmar ni cancelar desde aquí. Comunícate con la clínica.');
      }
      if (answer === 'CONFIRMAR') {
        if (a.status === 'PROGRAMADA') await this.appointments.changeStatusTx(db, actor, r.appointment_id, 'CONFIRMADA', 'Confirmó desde el recordatorio');
      } else {
        await this.appointments.changeStatusTx(db, actor, r.appointment_id, 'CANCELO', 'El paciente avisó desde el recordatorio que no podrá asistir');
        await this.notifications.notify(db, [a.professional_id], { kind: 'APPOINTMENT_CANCELLED', title: 'Un paciente canceló desde el recordatorio',
          link: '/agenda' });
        await this.notifications.notifyRole(db, 'RECEPCION', { kind: 'APPOINTMENT_CANCELLED', title: 'Un paciente canceló desde el recordatorio',
          body: 'El horario quedó libre.', link: `/recordatorios?cita=${r.appointment_id}` });
      }
      await db.query(`UPDATE reminders SET status = $2::reminder_status, responded_at = now(), response_note = $3, updated_at = now() WHERE id = $1`,
        [r.reminder_id, answer === 'CONFIRMAR' ? 'CONFIRMADO' : 'CANCELADO_POR_PACIENTE', via === 'WHATSAPP' ? 'Respondió con el botón de WhatsApp' : 'Respondió desde el enlace']);
      await this.audit.log(db, { action: answer === 'CONFIRMAR' ? 'REMINDER_CONFIRMED' : 'REMINDER_CANCELLED', entityType: 'reminder',
        entityId: r.reminder_id, patientId: r.patient_id, details: { via } });
    });
  }

  // --- Webhook de WhatsApp -------------------------------------------------
  verifyWebhook(mode?: string, verifyToken?: string, challenge?: string) {
    const expected = this.config.WHATSAPP_VERIFY_TOKEN;
    if (mode !== 'subscribe' || !expected || verifyToken !== expected || !challenge) throw new ForbiddenException('Verificación inválida');
    return challenge;
  }

  checkSignature(raw: Buffer | undefined, header: string | undefined) {
    const secret = this.config.WHATSAPP_APP_SECRET;
    if (!secret) throw new ForbiddenException('Webhook no configurado');
    if (!raw || !header?.startsWith('sha256=')) throw new ForbiddenException('Firma ausente');
    const expected = Buffer.from(createHmac('sha256', secret).update(raw).digest('hex'));
    const got = Buffer.from(header.slice(7));
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) throw new ForbiddenException('Firma inválida');
  }

  /** Estados de entrega y respuestas con botón. Lo desconocido se ignora (Meta reintenta si no respondemos 200). */
  async handleWebhook(body: any, m: RequestMeta) {
    const values = (body?.entry ?? []).flatMap((e: any) => (e?.changes ?? []).map((c: any) => c?.value ?? {}));
    for (const v of values) {
      for (const s of v.statuses ?? []) await this.applyStatus(String(s.id ?? ''), String(s.status ?? ''), s.errors?.[0]?.title, m);
      for (const msg of v.messages ?? []) {
        const ctxId = msg?.context?.id;
        const payload = msg?.button?.payload ?? msg?.interactive?.button_reply?.id;
        if (!ctxId || (payload !== 'CONFIRMAR' && payload !== 'CANCELAR')) continue;
        const r = await this.db.system(m, async (db) => (await db.query(`SELECT * FROM webhook_reminder($1)`, [ctxId])).rows[0]);
        if (!r) continue;
        const full = await this.db.asActor(systemActor(r.clinic_id, r.sys_user), m, async (db) => (await db.query(
          `SELECT r.id AS reminder_id, r.clinic_id, r.appointment_id, a.patient_id FROM reminders r JOIN appointments a ON a.id = r.appointment_id
            WHERE r.id = $1`, [r.reminder_id])).rows[0]);
        await this.applyAnswer({ ...full, sys_user: r.sys_user }, payload, m, 'WHATSAPP')
          .catch((e) => this.logger.warn(`Respuesta de WhatsApp no aplicada: ${(e as Error).message}`));
      }
    }
    return { ok: true };
  }

  private async applyStatus(providerId: string, status: string, error: string | undefined, m: RequestMeta) {
    if (!providerId) return;
    const r = await this.db.system(m, async (db) => (await db.query(`SELECT * FROM webhook_reminder($1)`, [providerId])).rows[0]);
    if (!r) return;
    await this.db.asActor(systemActor(r.clinic_id, r.sys_user), m, (db) => db.query(
      `UPDATE reminders SET
          delivered_at = CASE WHEN $2 IN ('delivered', 'read') THEN coalesce(delivered_at, now()) ELSE delivered_at END,
          read_at = CASE WHEN $2 = 'read' THEN coalesce(read_at, now()) ELSE read_at END,
          status = CASE WHEN $2 = 'failed' AND status = 'ENVIADO' THEN 'FALLIDO'::reminder_status ELSE status END,
          last_error = CASE WHEN $2 = 'failed' THEN left(coalesce($3, 'WhatsApp no pudo entregar el mensaje'), 500) ELSE last_error END,
          updated_at = now()
        WHERE id = $1`, [r.reminder_id, status, error ?? null]));
  }

  // --- Configuración ---------------------------------------------------------
  settings(actor: Actor, m: RequestMeta) {
    return this.db.asActor(actor, m, (db) => this.readSettings(db));
  }

  private async readSettings(db: Db) {
    const { rows: [c] } = await db.query(`SELECT auto_reminders, reminder_hours_before FROM clinics WHERE id = app_clinic_id()`);
    return { enabled: c.auto_reminders, hoursBefore: c.reminder_hours_before, mode: this.messaging.mode, channels: this.messaging.channels() };
  }

  updateSettings(actor: Actor, b: { enabled: boolean; hoursBefore: number }, m: RequestMeta) {
    return this.db.asActor(actor, m, async (db) => {
      if (b.enabled && !Object.values(this.messaging.channels()).some(Boolean)) {
        throw new BadRequestException('No hay ningún canal configurado en el servidor (WhatsApp o correo)');
      }
      await db.query(`UPDATE clinics SET auto_reminders = $1, reminder_hours_before = $2 WHERE id = app_clinic_id()`, [b.enabled, b.hoursBefore]);
      await this.audit.log(db, { action: 'REMINDER_SETTINGS_UPDATED', entityType: 'clinic', entityId: actor.clinicId, details: b });
      return this.readSettings(db);
    });
  }
}
