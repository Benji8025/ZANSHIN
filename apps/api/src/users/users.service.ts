import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { ROLES } from '@clinica/permissions';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import type { Actor, RequestMeta } from '../common/actor';

const profileSchema = z.object({
  discipline: z.enum(['PSICOLOGIA', 'PSIQUIATRIA']),
  displayName: z.string().min(2).max(120),
  professionalLicense: z.string().max(30).optional(),
  specialty: z.string().max(120).optional(),
  specialtyLicense: z.string().max(30).optional(),
  institution: z.string().max(200).optional(),
  calendarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
});

export const createUserSchema = z.object({
  email: z.email().max(200),
  fullName: z.string().min(2).max(200),
  phone: z.string().max(30).optional(),
  roles: z.array(z.enum(ROLES)).min(1),
  professionalProfile: profileSchema.optional(),
});
export const updateUserSchema = z.object({
  fullName: z.string().min(2).max(200).optional(),
  phone: z.string().max(30).nullable().optional(),
  status: z.enum(['ACTIVO', 'INACTIVO']).optional(),
  roles: z.array(z.enum(ROLES)).min(1).optional(),
  professionalProfile: profileSchema.optional(),
});
export type CreateUser = z.infer<typeof createUserSchema>;
export type UpdateUser = z.infer<typeof updateUserSchema>;

const tempPassword = () => randomBytes(12).toString('base64url');

const SELECT_USERS = `
  SELECT u.id, u.email, u.full_name, u.phone, u.status, u.created_at, u.archived_at,
         coalesce(array_agg(r.role::text ORDER BY r.role) FILTER (WHERE r.role IS NOT NULL), '{}') AS roles,
         to_jsonb(p) - 'clinic_id' - 'user_id' AS perfil, c.mfa_enabled, c.locked_until
    FROM users u
    LEFT JOIN user_roles r ON r.user_id = u.id
    LEFT JOIN professional_profiles p ON p.user_id = u.id
    LEFT JOIN auth.credentials c ON c.user_id = u.id`;

@Injectable()
export class UsersService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private validateRoles(roles: string[], profile?: CreateUser['professionalProfile'], hasExistingProfile = false) {
    const clinical = roles.filter((r) => r === 'PSICOLOGIA' || r === 'PSIQUIATRIA');
    if (clinical.length > 1) throw new BadRequestException('Un usuario clínico es de Psicología o de Psiquiatría, no ambos');
    if (clinical.length && !profile && !hasExistingProfile) {
      throw new BadRequestException('Los roles clínicos requieren perfil profesional (disciplina, nombre, cédula)');
    }
    if (clinical.length && profile && profile.discipline !== clinical[0]) {
      throw new BadRequestException('La disciplina del perfil no coincide con el rol');
    }
  }

  private async upsertProfile(db: Db, actor: Actor, userId: string, p: NonNullable<CreateUser['professionalProfile']>) {
    await db.query(
      `INSERT INTO professional_profiles (user_id, clinic_id, discipline, display_name, professional_license,
                                          specialty, specialty_license, institution, calendar_color)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, coalesce($9,'#4f46e5'))
       ON CONFLICT (user_id) DO UPDATE SET discipline = EXCLUDED.discipline, display_name = EXCLUDED.display_name,
         professional_license = EXCLUDED.professional_license, specialty = EXCLUDED.specialty,
         specialty_license = EXCLUDED.specialty_license, institution = EXCLUDED.institution,
         calendar_color = coalesce($9, professional_profiles.calendar_color), updated_at = now()`,
      [userId, actor.clinicId, p.discipline, p.displayName, p.professionalLicense ?? null, p.specialty ?? null,
       p.specialtyLicense ?? null, p.institution ?? null, p.calendarColor ?? null]);
  }

  list(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) =>
      (await db.query(`${SELECT_USERS} WHERE NOT u.is_system GROUP BY u.id, p.*, c.mfa_enabled, c.locked_until ORDER BY u.full_name`)).rows);
  }

  /** Directorio mínimo para todo el personal (agenda, asignaciones). */
  staff(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT u.id, u.full_name, p.discipline, p.display_name, p.calendar_color,
              array_agg(r.role::text ORDER BY r.role) AS roles
         FROM users u JOIN user_roles r ON r.user_id = u.id
         LEFT JOIN professional_profiles p ON p.user_id = u.id
        WHERE u.status = 'ACTIVO' AND u.archived_at IS NULL
        GROUP BY u.id, p.discipline, p.display_name, p.calendar_color
        ORDER BY u.full_name`)).rows);
  }

  private async getOne(db: Db, id: string) {
    const { rows: [u] } = await db.query(
      `${SELECT_USERS} WHERE u.id = $1 AND NOT u.is_system GROUP BY u.id, p.*, c.mfa_enabled, c.locked_until`, [id]);
    if (!u) throw new NotFoundException('Usuario no encontrado');
    return u;
  }

  async create(actor: Actor, input: CreateUser, meta: RequestMeta) {
    this.validateRoles(input.roles, input.professionalProfile);
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [dup] } = await db.query('SELECT 1 FROM auth.find_user_for_login($1)', [input.email]);
      if (dup) throw new ConflictException('Ya existe un usuario con ese correo');
      const { rows: [u] } = await db.query(
        `INSERT INTO users (clinic_id, email, full_name, phone, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [actor.clinicId, input.email, input.fullName, input.phone ?? null, actor.userId]);
      for (const role of new Set(input.roles)) {
        await db.query('INSERT INTO user_roles (user_id, role, clinic_id, granted_by) VALUES ($1,$2,$3,$4)',
          [u.id, role, actor.clinicId, actor.userId]);
      }
      if (input.professionalProfile) await this.upsertProfile(db, actor, u.id, input.professionalProfile);
      const temp = tempPassword();
      await db.query('INSERT INTO auth.credentials (user_id, password_hash, must_change) VALUES ($1,$2,true)',
        [u.id, await AuthService.hashPassword(temp)]);
      await this.audit.log(db, { action: 'USER_CREATED', entityType: 'user', entityId: u.id,
        accessBasis: 'DIRECCION', details: { roles: input.roles } });
      return { usuario: await this.getOne(db, u.id), contrasenaTemporal: temp };
    });
  }

  async update(actor: Actor, id: string, input: UpdateUser, meta: RequestMeta) {
    if (id === actor.userId && (input.status === 'INACTIVO' || (input.roles && !input.roles.includes('DIRECCION')))) {
      throw new BadRequestException('No puedes desactivarte ni quitarte el rol de Dirección a ti mismo');
    }
    return this.db.asActor(actor, meta, async (db) => {
      const current = await this.getOne(db, id);
      if (input.roles) this.validateRoles(input.roles, input.professionalProfile, current.perfil !== null);
      await db.query(
        `UPDATE users SET full_name = coalesce($2, full_name),
                          phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
                          status = coalesce($5::user_status, status), updated_at = now()
          WHERE id = $1`,
        [id, input.fullName ?? null, input.phone !== undefined, input.phone ?? null, input.status ?? null]);
      if (input.roles) {
        const next = new Set<string>(input.roles);
        const prev = new Set<string>(current.roles);
        for (const r of prev) if (!next.has(r)) await db.query('DELETE FROM user_roles WHERE user_id=$1 AND role=$2', [id, r]);
        for (const r of next) if (!prev.has(r)) {
          await db.query('INSERT INTO user_roles (user_id, role, clinic_id, granted_by) VALUES ($1,$2,$3,$4)',
            [id, r, actor.clinicId, actor.userId]);
        }
        await this.audit.log(db, { action: 'ROLES_CHANGED', entityType: 'user', entityId: id, accessBasis: 'DIRECCION',
          details: { antes: [...prev], despues: [...next] } });
      }
      if (input.professionalProfile) await this.upsertProfile(db, actor, id, input.professionalProfile);
      if (input.status === 'INACTIVO' || input.roles) await this.revokeAll(db, id);
      return this.getOne(db, id);
    });
  }

  private async revokeAll(db: Db, userId: string) {
    await db.query('UPDATE auth.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  }

  /** Verifica que el usuario exista y sea visible (misma clínica) antes de tocar `auth`. */
  private async assertUser(db: Db, id: string) {
    const { rowCount } = await db.query('SELECT 1 FROM users WHERE id = $1', [id]);
    if (!rowCount) throw new NotFoundException('Usuario no encontrado');
  }

  async resetPassword(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertUser(db, id);
      const temp = tempPassword();
      await db.query(
        `UPDATE auth.credentials SET password_hash = $2, must_change = true, failed_attempts = 0, locked_until = NULL
          WHERE user_id = $1`, [id, await AuthService.hashPassword(temp)]);
      await this.revokeAll(db, id);
      await this.audit.log(db, { action: 'PASSWORD_RESET', entityType: 'user', entityId: id, accessBasis: 'DIRECCION' });
      return { contrasenaTemporal: temp };
    });
  }

  async resetMfa(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertUser(db, id);
      await db.query(
        'UPDATE auth.credentials SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_last_step = NULL WHERE user_id = $1', [id]);
      await this.revokeAll(db, id);
      await this.audit.log(db, { action: 'MFA_RESET', entityType: 'user', entityId: id, accessBasis: 'DIRECCION' });
      return { ok: true };
    });
  }

  async revokeSessions(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.assertUser(db, id);
      await this.revokeAll(db, id);
      await this.audit.log(db, { action: 'SESSIONS_REVOKED', entityType: 'user', entityId: id, accessBasis: 'DIRECCION' });
      return { ok: true };
    });
  }
}
