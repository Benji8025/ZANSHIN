// Pruebas de seguridad a nivel base de datos: se conectan como `clinica_app`
// (el mismo rol que usa la API) y verifican que RLS y la bitácora se cumplan
// aunque la aplicación no filtre nada.
//
// Requiere un Postgres local. Variables:
//   TEST_PG_ADMIN_URL  (por defecto postgres://postgres@localhost:5432/postgres)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrate } from '../scripts/migrate.mjs';

const ADMIN = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const DB = `clinica_rls_test_${process.pid}`;
const withDb = (url, db) => { const u = new URL(url); u.pathname = `/${db}`; return u.toString(); };
const APP_PASSWORD = 'test-app-pw';

let owner, ids = {};

async function asApp(ctx, fn) {
  const u = new URL(withDb(ADMIN, DB));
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

before(async () => {
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  await migrate(withDb(ADMIN, DB), APP_PASSWORD);

  owner = new pg.Client({ connectionString: withDb(ADMIN, DB) });
  await owner.connect();
  const one = async (sql, p) => (await owner.query(sql, p)).rows[0].id;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica A') RETURNING id`);
  ids.clinicB = await one(`INSERT INTO clinics(name) VALUES ('Clínica B') RETURNING id`);
  const user = (email, clinic = ids.clinic) =>
    one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [clinic, email]);
  ids.dir = await user('dir@a.mx');
  ids.rec = await user('rec@a.mx');
  ids.psi1 = await user('psi1@a.mx');
  ids.psi2 = await user('psi2@a.mx');
  ids.psq = await user('psq@a.mx');
  ids.dirB = await user('dir@b.mx', ids.clinicB);
  const patient = (name, clinic = ids.clinic) =>
    one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,$2,'X') RETURNING id`, [clinic, name]);
  ids.p1 = await patient('Uno');     // psi1 + psq
  ids.p2 = await patient('Dos');     // psi2
  ids.pB = await patient('Otra clínica', ids.clinicB);
  const assign = (p, u, d) => owner.query(
    `INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,$4)`,
    [ids.clinic, p, u, d]);
  await assign(ids.p1, ids.psi1, 'PSICOLOGIA');
  await assign(ids.p1, ids.psq, 'PSIQUIATRIA');
  await assign(ids.p2, ids.psi2, 'PSICOLOGIA');
});

after(async () => {
  await owner?.end();
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.end();
});

const names = rows => rows.map(r => r.first_name).sort();
const ctx = (user, roles, clinic = ids.clinic) => ({ user, roles, clinic });

test('sin contexto no se ve ningún paciente', async () => {
  const rows = await asApp({}, c => c.query('SELECT * FROM patients').then(r => r.rows));
  assert.equal(rows.length, 0);
});

test('Dirección y Recepción ven a todos los pacientes de SU clínica', async () => {
  for (const [u, r] of [[ids.dir, 'DIRECCION'], [ids.rec, 'RECEPCION']]) {
    const rows = await asApp(ctx(u, r), c => c.query('SELECT first_name FROM patients').then(r => r.rows));
    assert.deepEqual(names(rows), ['Dos', 'Uno']);
  }
});

test('terapeuta solo ve a los pacientes de su equipo tratante', async () => {
  const psi1 = await asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT first_name FROM patients').then(r => r.rows));
  assert.deepEqual(names(psi1), ['Uno']);
  const psi2 = await asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT first_name FROM patients').then(r => r.rows));
  assert.deepEqual(names(psi2), ['Dos']);
});

test('psiquiatra ve al paciente compartido y a su terapeuta en las asignaciones', async () => {
  const rows = await asApp(ctx(ids.psq, 'PSIQUIATRIA'),
    c => c.query('SELECT professional_id FROM care_assignments').then(r => r.rows));
  assert.deepEqual(rows.map(r => r.professional_id).sort(), [ids.psi1, ids.psq].sort());
});

test('un terapeuta no puede modificar a un paciente ajeno (0 filas afectadas)', async () => {
  const n = await asApp(ctx(ids.psi2, 'PSICOLOGIA'),
    c => c.query(`UPDATE patients SET phone='555' WHERE id=$1`, [ids.p1]).then(r => r.rowCount));
  assert.equal(n, 0);
});

test('al terminar la asignación el terapeuta pierde el acceso', async () => {
  await owner.query(`UPDATE care_assignments SET ended_on=current_date WHERE professional_id=$1`, [ids.psi2]);
  const rows = await asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM patients').then(r => r.rows));
  assert.equal(rows.length, 0);
  await owner.query(`UPDATE care_assignments SET ended_on=NULL WHERE professional_id=$1`, [ids.psi2]);
});

test('aislamiento entre clínicas: Dirección de B no ve pacientes de A', async () => {
  const rows = await asApp(ctx(ids.dirB, 'DIRECCION', ids.clinicB),
    c => c.query('SELECT first_name FROM patients').then(r => r.rows));
  assert.deepEqual(names(rows), ['Otra clínica']);
});

test('Recepción y terapeutas no pueden crear usuarios ni otorgarse roles', async () => {
  for (const [u, r] of [[ids.rec, 'RECEPCION'], [ids.psi1, 'PSICOLOGIA']]) {
    await assert.rejects(asApp(ctx(u, r), c => c.query(
      `INSERT INTO users(clinic_id,email,full_name) VALUES ($1,'x${r}@a.mx','x')`, [ids.clinic])), /row-level security/);
    await assert.rejects(asApp(ctx(u, r), c => c.query(
      `INSERT INTO user_roles(user_id,role,clinic_id) VALUES ($1,'DIRECCION',$2)`, [u, ids.clinic])), /row-level security/);
  }
});

test('la app no puede borrar pacientes (sin permiso DELETE)', async () => {
  await assert.rejects(asApp(ctx(ids.dir, 'DIRECCION'),
    c => c.query('DELETE FROM patients WHERE id=$1', [ids.p1])), /permission denied/);
});

test('la bitácora: solo Dirección la lee, nadie la modifica, y la cadena es verificable', async () => {
  // Una escritura deja rastro automático (trigger) con el actor del contexto.
  await asApp(ctx(ids.rec, 'RECEPCION'),
    c => c.query(`UPDATE patients SET phone='5512345678' WHERE id=$1`, [ids.p2]));
  const log = await asApp(ctx(ids.dir, 'DIRECCION'), c => c.query(
    `SELECT * FROM audit.audit_log WHERE entity_type='patients' AND action='DB_UPDATE' ORDER BY id DESC LIMIT 1`).then(r => r.rows[0]));
  assert.equal(log.actor_user_id, ids.rec);
  assert.deepEqual(log.details, { columns: ['phone'] });   // columnas, nunca valores
  assert.equal(log.patient_id, ids.p2);

  const seen = await asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM audit.audit_log').then(r => r.rowCount));
  assert.equal(seen, 0);

  await assert.rejects(asApp(ctx(ids.dir, 'DIRECCION'), c => c.query('DELETE FROM audit.audit_log')), /permission denied/);
  await assert.rejects(owner.query('UPDATE audit.audit_log SET action=\'X\''), /solo inserción/);

  const broken = await asApp(ctx(ids.dir, 'DIRECCION'),
    c => c.query('SELECT audit.verify_chain($1) AS b', [ids.clinic]).then(r => r.rows[0].b));
  assert.equal(broken, null);
});

test('la verificación detecta una bitácora alterada', async () => {
  // Simula manipulación directa por un superusuario que desactiva el trigger.
  await owner.query('ALTER TABLE audit.audit_log DISABLE TRIGGER audit_log_immutable');
  const { rows: [r] } = await owner.query(
    `SELECT id FROM audit.audit_log WHERE clinic_id=$1 ORDER BY id LIMIT 1 OFFSET 1`, [ids.clinic]);
  await owner.query(`UPDATE audit.audit_log SET details='{"alterado":true}' WHERE id=$1`, [r.id]);
  await owner.query('ALTER TABLE audit.audit_log ENABLE TRIGGER audit_log_immutable');
  const { rows: [v] } = await owner.query('SELECT audit.verify_chain($1) AS b', [ids.clinic]);
  assert.equal(String(v.b), String(r.id));
});
