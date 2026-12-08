import { Injectable } from '@nestjs/common';
import { DbService, Db } from '../db/db.service';
import type { Actor, RequestMeta } from '../common/actor';

export interface Notice {
  kind: string;
  title: string;
  body?: string;
  link?: string;
}

/**
 * Avisos dentro del sistema. Nunca llevan contenido clínico: solo quién, qué
 * trámite y dónde verlo. Se insertan SIN `RETURNING` porque quien avisa a otro
 * no puede leer el aviso ajeno (RLS).
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly db: DbService) {}

  async notify(db: Db, userIds: string[], n: Notice) {
    const unique = [...new Set(userIds)];
    if (!unique.length) return;
    await db.query(
      `INSERT INTO notifications (clinic_id, user_id, kind, title, body, link)
       SELECT app_clinic_id(), u, $2, $3, $4, $5 FROM unnest($1::uuid[]) u`,
      [unique, n.kind, n.title, n.body ?? null, n.link ?? null]);
  }

  /** A todos los usuarios activos con un rol (p. ej. Dirección), salvo quien origina el aviso. */
  async notifyRole(db: Db, role: string, n: Notice, exceptUserId?: string) {
    const { rows } = await db.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id
        WHERE r.role = $1::app_role AND u.status = 'ACTIVO' AND u.id IS DISTINCT FROM $2::uuid`,
      [role, exceptUserId ?? null]);
    await this.notify(db, rows.map((r) => r.id), n);
  }

  list(actor: Actor, meta: RequestMeta, onlyUnread: boolean) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT id, kind, title, body, link, created_at, read_at FROM notifications
        WHERE user_id = app_user_id() AND ($1::boolean IS FALSE OR read_at IS NULL)
        ORDER BY created_at DESC LIMIT 50`, [onlyUnread])).rows);
  }

  unreadCount(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM notifications WHERE user_id = app_user_id() AND read_at IS NULL`);
      return { sinLeer: r.n };
    });
  }

  /** Marca como leído un aviso, todos, o los que llevan a una página (al abrirla ya se atendieron). */
  markRead(actor: Actor, meta: RequestMeta, id?: string, link?: string) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rowCount } = await db.query(
        `UPDATE notifications SET read_at = now()
          WHERE user_id = app_user_id() AND read_at IS NULL AND ($1::uuid IS NULL OR id = $1)
            AND ($2::text IS NULL OR link = $2)`, [id ?? null, link ?? null]);
      return { marcados: rowCount };
    });
  }
}
