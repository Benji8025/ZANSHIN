// Aplica db/migrations/*.sql en orden, una vez cada una, dentro de una transacción.
// Uso: DATABASE_OWNER_URL=... APP_DB_PASSWORD=... node scripts/migrate.mjs
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(url = process.env.DATABASE_OWNER_URL, appPassword = process.env.APP_DB_PASSWORD) {
  if (!url) throw new Error('Falta DATABASE_OWNER_URL');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Rol de la aplicación: puede iniciar sesión, NO es dueño ni salta RLS.
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clinica_app') THEN
        CREATE ROLE clinica_app LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF; END $$;`);
    if (appPassword) {
      await client.query(`ALTER ROLE clinica_app PASSWORD ${client.escapeLiteral(appPassword)}`);
    }
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    const files = (await readdir(dir)).filter(f => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        console.log(`✔ ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migración ${f} falló: ${e.message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate().catch(e => { console.error(e.message); process.exit(1); });
}
