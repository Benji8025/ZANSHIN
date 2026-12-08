import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export const hashGuestCode = (code: string) => createHash('sha256').update(code).digest('hex');

/** JWT HS256 que entiende Jitsi (prosody `token` auth): aud=jitsi, iss=app id, sub=dominio, room=sala. */
export function jitsiToken(cfg: { appId: string; secret: string; domain: string }, room: string,
  user: { id: string; name: string; moderator: boolean }, exp: Date, now = new Date()) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    aud: 'jitsi', iss: cfg.appId, sub: cfg.domain, room,
    nbf: Math.floor(now.getTime() / 1000) - 60, exp: Math.floor(exp.getTime() / 1000),
    moderator: user.moderator,
    context: { user: { id: user.id, name: user.name, moderator: user.moderator ? 'true' : 'false' },
      features: { recording: false, livestreaming: false, transcription: false } },
  }));
  const sig = b64url(createHmac('sha256', cfg.secret).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

/** Ventanas: el profesional entra 30 min antes y hasta 60 min después del fin; el paciente 15 antes y hasta 30 después. */
const HOST_BEFORE = 30, HOST_AFTER = 60, GUEST_BEFORE = 15, GUEST_AFTER = 30;
const LIVE = ['PROGRAMADA', 'CONFIRMADA', 'ASISTIO'];
const min = (n: number) => n * 60_000;

@Injectable()
export class VideoService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private jitsi() {
    const { JITSI_DOMAIN: domain, JITSI_APP_ID: appId, JITSI_APP_SECRET: secret } = this.config;
    if (!domain || !appId || !secret) throw new ServiceUnavailableException('La videollamada no está configurada en este servidor');
    return { domain, appId, secret };
  }

  private async appointment(db: Db, id: string) {
    const { rows: [a] } = await db.query(
      `SELECT a.id, a.patient_id, a.professional_id, a.status, a.modality, a.video_room, lower(a.period) AS starts_at, upper(a.period) AS ends_at,
              coalesce(pp.display_name, u.full_name) AS profesional
         FROM appointments a JOIN users u ON u.id = a.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
        WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('Cita no encontrada');
    if (a.modality !== 'EN_LINEA') throw new ConflictException('La cita es presencial');
    if (!LIVE.includes(a.status)) throw new ConflictException('La cita está cancelada o marcada como inasistencia');
    return a;
  }

  private async ensureRoom(db: Db, a: { id: string; video_room: string | null }) {
    if (a.video_room) return a.video_room;
    const room = `zs-${randomBytes(15).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, 'x')}`;
    const { rows: [r] } = await db.query(
      `UPDATE appointments SET video_room = coalesce(video_room, $2) WHERE id = $1 RETURNING video_room`, [a.id, room]);
    return r.video_room as string;
  }

  /** El profesional de la cita entra como moderador (abre la sala y admite desde la sala de espera). */
  host(actor: Actor, id: string, m: RequestMeta) {
    const cfg = this.jitsi();
    return this.db.asActor(actor, m, async (db) => {
      const a = await this.appointment(db, id);
      if (a.professional_id !== actor.userId) throw new ForbiddenException('Solo el profesional de la cita abre la videollamada');
      const now = Date.now();
      if (now < a.starts_at.getTime() - min(HOST_BEFORE)) {
        throw new ConflictException(`La sala se abre ${HOST_BEFORE} minutos antes de la cita`);
      }
      if (now > a.ends_at.getTime() + min(HOST_AFTER)) throw new ConflictException('La cita ya terminó');
      const room = await this.ensureRoom(db, a);
      const exp = new Date(a.ends_at.getTime() + min(HOST_AFTER));
      const jwt = jitsiToken(cfg, room, { id: actor.userId, name: a.profesional, moderator: true }, exp);
      await this.audit.log(db, { action: 'VIDEO_HOST_JOINED', entityType: 'appointment', entityId: id, patientId: a.patient_id });
      return { domain: cfg.domain, room, jwt, displayName: a.profesional, startsAt: a.starts_at, endsAt: a.ends_at };
    });
  }

  /** Genera (o regenera, invalidando el anterior) el enlace de invitado del paciente. */
  guestLink(actor: Actor, id: string, m: RequestMeta) {
    this.jitsi();
    return this.db.asActor(actor, m, async (db) => {
      const a = await this.appointment(db, id);
      const frontDesk = actor.roles.includes('DIRECCION') || actor.roles.includes('RECEPCION');
      if (!frontDesk && a.professional_id !== actor.userId) throw new ForbiddenException('No puedes generar el enlace de esta cita');
      if (Date.now() > a.ends_at.getTime() + min(GUEST_AFTER)) throw new ConflictException('La cita ya terminó');
      await this.ensureRoom(db, a);
      const code = randomBytes(24).toString('base64url');
      await db.query(`UPDATE appointments SET video_guest_hash = $2 WHERE id = $1`, [id, hashGuestCode(code)]);
      await this.audit.log(db, { action: 'VIDEO_LINK_CREATED', entityType: 'appointment', entityId: id, patientId: a.patient_id });
      return { url: this.guestUrl(code) };
    });
  }

  guestUrl(code: string) {
    return `${this.config.WEB_ORIGIN.replace(/\/$/, '')}/sala/${code}`;
  }

  /** Página pública del paciente: datos mínimos y, dentro de la ventana, su token de invitado (sin moderación, entra a sala de espera). */
  guest(code: string, m: RequestMeta) {
    const cfg = this.jitsi();
    return this.db.system(m, async (db) => {
      const { rows: [g] } = await db.query(`SELECT * FROM public_video_guest($1)`, [hashGuestCode(code)]);
      if (!g) throw new NotFoundException('El enlace no es válido o fue reemplazado. Pide uno nuevo a la clínica.');
      const base = { clinic: g.clinic_name, professional: g.professional_name, startsAt: g.starts_at, endsAt: g.ends_at, timezone: g.timezone };
      if (g.modality !== 'EN_LINEA' || !LIVE.includes(g.status)) return { ...base, state: 'CANCELADA' as const };
      const now = Date.now();
      if (now < g.starts_at.getTime() - min(GUEST_BEFORE)) return { ...base, state: 'TEMPRANO' as const, opensAt: new Date(g.starts_at.getTime() - min(GUEST_BEFORE)) };
      if (now > g.ends_at.getTime() + min(GUEST_AFTER)) return { ...base, state: 'TERMINADA' as const };
      const exp = new Date(g.ends_at.getTime() + min(GUEST_AFTER));
      const jwt = jitsiToken(cfg, g.room, { id: `paciente-${g.appointment_id}`, name: g.patient_first_name, moderator: false }, exp);
      await this.audit.log(db, { action: 'VIDEO_GUEST_JOINED', entityType: 'appointment', entityId: g.appointment_id, patientId: g.patient_id,
        clinicId: g.clinic_id });
      return { ...base, state: 'ABIERTA' as const, domain: cfg.domain, room: g.room, jwt, displayName: g.patient_first_name };
    });
  }
}
