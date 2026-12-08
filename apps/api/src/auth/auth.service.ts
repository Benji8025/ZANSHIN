import { ConflictException, Inject, Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import argon2 from 'argon2';
import { permissionsFor, isRole, Role } from '@clinica/permissions';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';
import { newTotpSecret, totpUri, verifyTotp } from './totp';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const INVALID = 'Correo o contraseña incorrectos, o cuenta bloqueada temporalmente';
// Hash señuelo: igualar tiempos cuando el correo no existe.
const DUMMY_HASH = argon2.hash('señuelo-no-es-una-contraseña', { type: argon2.argon2id });

export interface SessionResult { token: string; expiresAt: Date }

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  static hashPassword(pw: string) {
    return argon2.hash(pw, { type: argon2.argon2id });
  }

  // ------------------------------------------------------------------ login
  async login(email: string, password: string, meta: RequestMeta): Promise<SessionResult & { mfaEnrolled: boolean }> {
    const outcome = await this.db.system(meta, async (db) => {
      const { rows: [u] } = await db.query('SELECT * FROM auth.find_user_for_login($1)', [email]);
      if (!u) {
        await argon2.verify(await DUMMY_HASH, password);
        return { ok: false as const };
      }
      const { rows: [cred] } = await db.query(
        'SELECT * FROM auth.credentials WHERE user_id = $1 FOR UPDATE', [u.user_id]);
      const locked = cred?.locked_until && new Date(cred.locked_until) > new Date();
      const usable = cred && u.status === 'ACTIVO' && !u.archived && !locked;
      const valid = cred ? await argon2.verify(cred.password_hash, password) : false;

      if (!usable || !valid) {
        if (cred && !locked && !valid) await this.registerFailure(db, u.user_id);
        await this.audit.log(db, { action: 'LOGIN_FAILED', entityType: 'user', entityId: u.user_id,
          clinicId: u.clinic_id, actorId: u.user_id,
          details: { motivo: !valid ? 'contraseña' : locked ? 'bloqueada' : 'inactiva' } });
        return { ok: false as const };
      }
      await db.query('UPDATE auth.credentials SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1', [u.user_id]);
      const session = await this.createSession(db, u.user_id, u.clinic_id, false, meta);
      await this.audit.log(db, { action: 'LOGIN_PASSWORD_OK', entityType: 'user', entityId: u.user_id,
        clinicId: u.clinic_id, actorId: u.user_id });
      return { ok: true as const, ...session, mfaEnrolled: cred.mfa_enabled as boolean };
    });
    // La transacción ya se confirmó: el intento fallido y su bitácora persisten.
    if (!outcome.ok) throw new UnauthorizedException(INVALID);
    return outcome;
  }

  private async registerFailure(db: Db, userId: string) {
    await db.query(
      `UPDATE auth.credentials
          SET failed_attempts = failed_attempts + 1,
              locked_until = CASE WHEN failed_attempts + 1 >= $2
                                  THEN now() + make_interval(mins => $3) END
        WHERE user_id = $1`,
      [userId, MAX_FAILED, LOCK_MINUTES]);
  }

  private async createSession(db: Db, userId: string, clinicId: string, mfaVerified: boolean, meta: RequestMeta): Promise<SessionResult> {
    const token = CryptoService.newToken();
    const expiresAt = new Date(Date.now() + this.config.SESSION_ABSOLUTE_HOURS * 3600_000);
    await db.query(
      `INSERT INTO auth.sessions (user_id, clinic_id, token_hash, mfa_verified, expires_at, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, clinicId, CryptoService.hashToken(token), mfaVerified, expiresAt, meta.ip ?? null, meta.userAgent ?? null]);
    return { token, expiresAt };
  }

  /** Sustituye el token tras elevar privilegios (MFA) para evitar fijación de sesión. */
  private async elevateSession(db: Db, actor: Actor, meta: RequestMeta): Promise<SessionResult> {
    await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE id = $1', [actor.sessionId]);
    return this.createSession(db, actor.userId, actor.clinicId, true, meta);
  }

  // ------------------------------------------------------------- sesiones
  /** Resuelve la cookie a un Actor, o null si la sesión no es válida. */
  async resolveSession(token: string, meta: RequestMeta): Promise<Actor | null> {
    return this.db.system(meta, async (db) => {
      const { rows: [s] } = await db.query(
        `SELECT s.id, s.user_id, s.clinic_id, s.mfa_verified, c.must_change,
                s.last_seen_at < now() - interval '60 seconds' AS stale
           FROM auth.sessions s JOIN auth.credentials c ON c.user_id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
            AND s.last_seen_at > now() - make_interval(mins => $2)`,
        [CryptoService.hashToken(token), this.config.SESSION_IDLE_MINUTES]);
      if (!s) return null;
      if (s.stale) await db.query('UPDATE auth.sessions SET last_seen_at = now() WHERE id = $1', [s.id]);

      // Ya con contexto de usuario: leer estado y roles bajo RLS.
      await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', $2, true)`,
        [s.user_id, s.clinic_id]);
      const { rows: [u] } = await db.query(
        `SELECT status, archived_at FROM users WHERE id = $1`, [s.user_id]);
      if (!u || u.status !== 'ACTIVO' || u.archived_at) return null;
      const { rows: roles } = await db.query('SELECT role FROM user_roles WHERE user_id = $1', [s.user_id]);
      return {
        userId: s.user_id, clinicId: s.clinic_id, sessionId: s.id,
        roles: roles.map((r) => r.role).filter(isRole) as Role[],
        mfaVerified: s.mfa_verified, mustChangePassword: s.must_change,
      };
    });
  }

  async logout(actor: Actor, meta: RequestMeta) {
    await this.db.asActor(actor, meta, async (db) => {
      await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE id = $1', [actor.sessionId]);
      await this.audit.log(db, { action: 'LOGOUT', entityType: 'user', entityId: actor.userId });
    });
  }

  async me(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [u] } = await db.query(
        `SELECT u.id, u.email, u.full_name, c.name AS clinic_name, c.timezone, cr.mfa_enabled,
                p.discipline, p.display_name, p.calendar_color
           FROM users u JOIN clinics c ON c.id = u.clinic_id
           JOIN auth.credentials cr ON cr.user_id = u.id
           LEFT JOIN professional_profiles p ON p.user_id = u.id
          WHERE u.id = $1`, [actor.userId]);
      return {
        id: u.id, email: u.email, nombre: u.full_name, clinica: u.clinic_name, zonaHoraria: u.timezone,
        roles: actor.roles, permisos: permissionsFor(actor.roles),
        perfilProfesional: u.discipline ? { disciplina: u.discipline, nombreVisible: u.display_name, color: u.calendar_color } : null,
        mfa: { activada: u.mfa_enabled, verificadaEnEstaSesion: actor.mfaVerified },
        debeCambiarContrasena: actor.mustChangePassword,
      };
    });
  }

  async listSessions(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT id, created_at, last_seen_at, host(ip) AS ip, user_agent, id = $2 AS actual
         FROM auth.sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        ORDER BY last_seen_at DESC`, [actor.userId, actor.sessionId])).rows);
  }

  async revokeOwnSession(actor: Actor, sessionId: string, meta: RequestMeta) {
    await this.db.asActor(actor, meta, async (db) => {
      await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2', [sessionId, actor.userId]);
      await this.audit.log(db, { action: 'SESSION_REVOKED', entityType: 'session', entityId: sessionId });
    });
  }

  // ------------------------------------------------------------------ MFA
  async mfaSetup(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query(
        `SELECT c.mfa_enabled, u.email, cl.name AS clinic FROM auth.credentials c
           JOIN users u ON u.id = c.user_id JOIN clinics cl ON cl.id = u.clinic_id
          WHERE c.user_id = $1`, [actor.userId]);
      if (c.mfa_enabled) throw new ConflictException('La verificación en dos pasos ya está activada');
      const secret = newTotpSecret();
      await db.query('UPDATE auth.credentials SET mfa_secret_enc = $2 WHERE user_id = $1',
        [actor.userId, this.crypto.encrypt(secret, `mfa:${actor.userId}`)]);
      return { otpauthUrl: totpUri(secret, c.email, c.clinic), secreto: secret };
    });
  }

  async mfaActivate(actor: Actor, code: string, meta: RequestMeta) {
    return this.checkCode(actor, code, meta, 'activate');
  }

  async mfaVerify(actor: Actor, code: string, meta: RequestMeta) {
    return this.checkCode(actor, code, meta, 'verify');
  }

  private async checkCode(actor: Actor, code: string, meta: RequestMeta, mode: 'activate' | 'verify'): Promise<SessionResult> {
    const result = await this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query(
        'SELECT * FROM auth.credentials WHERE user_id = $1 FOR UPDATE', [actor.userId]);
      if (c.locked_until && new Date(c.locked_until) > new Date()) return { error: 'bloqueada' as const };
      if (mode === 'activate' && c.mfa_enabled) throw new ConflictException('La verificación en dos pasos ya está activada');
      if (mode === 'verify' && !c.mfa_enabled) throw new BadRequestException('Primero configura la verificación en dos pasos');
      if (!c.mfa_secret_enc) throw new BadRequestException('Primero solicita la configuración de la verificación en dos pasos');

      const step = verifyTotp(this.crypto.decrypt(c.mfa_secret_enc, `mfa:${actor.userId}`), code);
      if (step === null || (c.mfa_last_step !== null && step <= Number(c.mfa_last_step))) {
        await this.registerFailure(db, actor.userId);
        await this.audit.log(db, { action: 'MFA_FAILED', entityType: 'user', entityId: actor.userId });
        return { error: 'codigo' as const };
      }
      await db.query(
        `UPDATE auth.credentials SET mfa_enabled = true, mfa_last_step = $2, failed_attempts = 0, locked_until = NULL
          WHERE user_id = $1`, [actor.userId, step]);
      await this.audit.log(db, { action: mode === 'activate' ? 'MFA_ENROLLED' : 'LOGIN', entityType: 'user', entityId: actor.userId });
      return this.elevateSession(db, actor, meta);
    });
    if ('error' in result) {
      throw new UnauthorizedException(result.error === 'bloqueada'
        ? 'Cuenta bloqueada temporalmente por intentos fallidos'
        : 'Código incorrecto o ya utilizado');
    }
    return result;
  }

  // ----------------------------------------------------------- contraseña
  async changePassword(actor: Actor, current: string, next: string, meta: RequestMeta) {
    await this.db.asActor(actor, meta, async (db) => {
      const { rows: [c] } = await db.query('SELECT password_hash FROM auth.credentials WHERE user_id = $1', [actor.userId]);
      if (!(await argon2.verify(c.password_hash, current))) throw new UnauthorizedException('La contraseña actual no es correcta');
      if (await argon2.verify(c.password_hash, next)) throw new BadRequestException('La nueva contraseña debe ser distinta');
      await db.query(
        `UPDATE auth.credentials SET password_hash = $2, must_change = false, password_changed_at = now() WHERE user_id = $1`,
        [actor.userId, await AuthService.hashPassword(next)]);
      // Cierra las demás sesiones abiertas.
      await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
        [actor.userId, actor.sessionId]);
      await this.audit.log(db, { action: 'PASSWORD_CHANGED', entityType: 'user', entityId: actor.userId });
    });
  }
}
