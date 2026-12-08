import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { APP_CONFIG, AppConfig } from '../config';
import type { Actor, RequestMeta } from '../common/actor';

export type Db = PoolClient;

/**
 * Toda consulta de negocio pasa por `asActor`: abre una transacción y fija el
 * contexto que leen las políticas RLS (SET LOCAL, vive solo en esa transacción,
 * así que no se filtra entre peticiones que comparten conexión del pool).
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  asActor<T>(actor: Pick<Actor, 'userId' | 'clinicId' | 'roles'>, meta: RequestMeta, fn: (db: Db) => Promise<T>): Promise<T> {
    return this.tx(
      { userId: actor.userId, clinicId: actor.clinicId, roles: actor.roles.join(','), ...meta },
      fn,
    );
  }

  /** Transacción sin usuario (login, resolución de sesión). Solo toca el esquema `auth`. */
  system<T>(meta: RequestMeta, fn: (db: Db) => Promise<T>): Promise<T> {
    return this.tx({ ...meta }, fn);
  }

  private async tx<T>(
    ctx: { userId?: string; clinicId?: string; roles?: string } & RequestMeta,
    fn: (db: Db) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', $2, true),
                set_config('app.roles', $3, true), set_config('app.ip', $4, true),
                set_config('app.user_agent', $5, true), set_config('app.request_id', $6, true)`,
        [ctx.userId ?? '', ctx.clinicId ?? '', ctx.roles ?? '', ctx.ip ?? '', ctx.userAgent ?? '', ctx.requestId ?? ''],
      );
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }
}
