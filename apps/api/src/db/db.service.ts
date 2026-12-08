import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

// Las columnas `date` (fecha de nacimiento, de sesión…) se devuelven tal cual, "YYYY-MM-DD".
// Convertirlas a Date las pondría a medianoche de la zona del servidor y podrían correrse un día.
types.setTypeParser(types.builtins.DATE, (v) => v);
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
  private readonly logger = new Logger('Db');
  /** Zona horaria de cada clínica. No hay aún pantalla para cambiarla; cuando la haya, debe vaciar esta caché. */
  private readonly clinicTz = new Map<string, string>();

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
    // Un cliente inactivo puede perder su conexión (reinicio de Postgres, red). Sin este
    // manejador el evento 'error' derriba el proceso; el pool descarta ese cliente y abre otro.
    this.pool.on('error', (err) => this.logger.warn(`Conexión inactiva a Postgres perdida: ${err.message}`));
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
      // current_date y now()::date (altas, inicio y fin de asignaciones, «mañana») deben ser
      // fechas de la clínica, no de UTC: a las 19:00 en CDMX en UTC ya es el día siguiente.
      if (ctx.clinicId) {
        let tz = this.clinicTz.get(ctx.clinicId);
        if (!tz) {
          const r = await client.query<{ timezone: string }>('SELECT timezone FROM clinics WHERE id = $1', [ctx.clinicId]);
          tz = r.rows[0]?.timezone ?? 'America/Mexico_City';
          this.clinicTz.set(ctx.clinicId, tz);
        }
        await client.query(`SELECT set_config('TimeZone', $1, true)`, [tz]);
      }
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
