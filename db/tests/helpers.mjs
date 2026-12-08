// Utilidades compartidas por las pruebas de base de datos.
import pg from 'pg';
import { migrate } from '../scripts/migrate.mjs';

export const ADMIN = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const APP_PASSWORD = 'test-app-pw';
const withDb = (url, db) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString(); };

/** Crea una base temporal migrada y devuelve helpers para usarla como dueño o como la app. */
export async function createTestDb(name) {
  const db = `${name}_${process.pid}`;
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${db}`);
  await admin.end();
  await migrate(withDb(ADMIN, db), APP_PASSWORD);
  const owner = new pg.Client({ connectionString: withDb(ADMIN, db) });
  await owner.connect();

  async function asApp(ctx, fn) {
    const u = new URL(withDb(ADMIN, db));
    u.username = 'clinica_app'; u.password = APP_PASSWORD;
    const c = new pg.Client({ connectionString: u.toString() });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.user_id',$1,true), set_config('app.clinic_id',$2,true),
                            set_config('app.roles',$3,true)`, [ctx.user ?? '', ctx.clinic ?? '', ctx.roles ?? '']);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally { await c.end(); }
  }

  async function drop() {
    await owner.end();
    const a = new pg.Client({ connectionString: ADMIN });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await a.end();
  }

  const one = async (sql, p) => (await owner.query(sql, p)).rows[0]?.id;
  return { owner, asApp, drop, one };
}
