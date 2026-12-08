// Fase 3: recetas con folio, medicamentos activos y estudios médicos.
// Se ejecuta como `clinica_app`: lo que la base impide aunque la API fallara.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers.mjs';

let t, ids = {};
const ctx = (user, roles) => ({ user, roles, clinic: ids.clinic });
const as = (user, roles, sql, params = []) => t.asApp(ctx(user, roles), (c) => c.query(sql, params));
const count = async (user, roles, table) => (await as(user, roles, `SELECT 1 FROM ${table}`)).rowCount;

before(async () => {
  t = await createTestDb('clinica_psiq_test');
  const { one } = t;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica') RETURNING id`);
  const user = (e) => one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [ids.clinic, e]);
  ids.dir = await user('dir@x.mx');
  ids.rec = await user('rec@x.mx');
  ids.ana = await user('ana@x.mx');       // psicóloga de p1
  ids.perez = await user('perez@x.mx');   // psiquiatra de p1
  ids.soto = await user('soto@x.mx');     // psiquiatra ajeno a p1
  ids.p1 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Uno','X') RETURNING id`, [ids.clinic]);
  const assign = (p, u, d) => one(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,$4) RETURNING id`,
    [ids.clinic, p, u, d]);
  await assign(ids.p1, ids.ana, 'PSICOLOGIA');
  ids.aPerez = await assign(ids.p1, ids.perez, 'PSIQUIATRIA');
});
after(() => t.drop());

const folio = (user, roles, series) => as(user, roles, 'SELECT next_folio($1) AS f', [series]).then((r) => r.rows[0].f);
const newRx = async (user, roles = 'PSIQUIATRIA') => {
  const f = await folio(user, roles, 'RX');
  const { rows: [r] } = await as(user, roles,
    `INSERT INTO prescriptions(clinic_id,patient_id,prescriber_id,folio,snapshot_enc,content_hash,verification_code,
                               prescriber_name,prescriber_license,patient_initials,has_controlled)
     VALUES ($1,$2,$3,$4,'v1:receta','h',md5(random()::text),'Dr. Pérez','1234567','U.X.',true) RETURNING id, folio, verification_code`,
    [ids.clinic, ids.p1, user, f]);
  return r;
};
const newStudy = async (user, roles = 'PSIQUIATRIA') => {
  const f = await folio(user, roles, 'EST');
  return (await as(user, roles,
    `INSERT INTO medical_studies(clinic_id,patient_id,ordered_by,folio,kind,name) VALUES ($1,$2,$3,$4,'LABORATORIO','Biometría hemática') RETURNING id`,
    [ids.clinic, ids.p1, user, f])).rows[0].id;
};

test('folios consecutivos por serie y año, sin acceso directo a los contadores', async () => {
  const y = new Date().getFullYear();
  assert.equal(await folio(ids.perez, 'PSIQUIATRIA', 'RX'), `RX-${y}-00001`);
  assert.equal(await folio(ids.perez, 'PSIQUIATRIA', 'RX'), `RX-${y}-00002`);
  assert.equal(await folio(ids.perez, 'PSIQUIATRIA', 'EST'), `EST-${y}-00001`);
  assert.equal(await count(ids.dir, 'DIRECCION', 'folio_counters').catch(() => 'denegado'), 'denegado');
  await assert.rejects(t.asApp({ user: ids.perez, roles: 'PSIQUIATRIA' }, (c) => c.query(`SELECT next_folio('RX')`)), /Sin clínica/);
});

test('recetas: solo psiquiatría del equipo tratante emite, a su nombre', async () => {
  ids.rx = await newRx(ids.perez);
  await assert.rejects(newRx(ids.soto), /row-level security/);              // psiquiatra ajeno
  await assert.rejects(newRx(ids.ana, 'PSICOLOGIA'), /row-level security/);  // psicóloga del equipo
  await assert.rejects(newRx(ids.dir, 'DIRECCION'), /row-level security/);
  // A nombre de otro, no
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `INSERT INTO prescriptions(clinic_id,patient_id,prescriber_id,folio,snapshot_enc,content_hash,verification_code,prescriber_name,prescriber_license,patient_initials)
     VALUES ($1,$2,$3,'RX-X','v1:x','h',md5(random()::text),'x','x','x')`, [ids.clinic, ids.p1, ids.soto]), /row-level security/);
});

test('recetas: las leen psiquiatría del equipo y Dirección; psicología, Recepción y ajenos no', async () => {
  for (const [u, r, n] of [[ids.perez, 'PSIQUIATRIA', 1], [ids.dir, 'DIRECCION', 1], [ids.ana, 'PSICOLOGIA', 0],
    [ids.rec, 'RECEPCION', 0], [ids.soto, 'PSIQUIATRIA', 0]]) {
    assert.equal(await count(u, r, 'prescriptions'), n, `recetas para ${r}`);
  }
});

test('recetas: inmutables; solo se cancelan con motivo y nunca se borran', async () => {
  await assert.rejects(t.owner.query(`UPDATE prescriptions SET snapshot_enc='v1:otra' WHERE id=$1`, [ids.rx.id]), /no se modifica/);
  await assert.rejects(t.owner.query(`DELETE FROM prescriptions WHERE id=$1`, [ids.rx.id]), /no se borra/);
  // Ni al cancelar se cuelan otros cambios
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `UPDATE prescriptions SET status='CANCELADA', cancelled_at=now(), cancelled_by=$2, cancel_reason='x', folio='RX-0' WHERE id=$1`,
    [ids.rx.id, ids.perez]), /no se modifica/);
  // Un psiquiatra ajeno ni la ve
  assert.equal((await as(ids.soto, 'PSIQUIATRIA',
    `UPDATE prescriptions SET status='CANCELADA', cancelled_at=now(), cancelled_by=$2, cancel_reason='x' WHERE id=$1`, [ids.rx.id, ids.soto])).rowCount, 0);
  await as(ids.perez, 'PSIQUIATRIA',
    `UPDATE prescriptions SET status='CANCELADA', cancelled_at=now(), cancelled_by=$2, cancel_reason='Error en dosis' WHERE id=$1`, [ids.rx.id, ids.perez]);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `UPDATE prescriptions SET status='EMITIDA', cancelled_at=NULL, cancelled_by=NULL, cancel_reason=NULL WHERE id=$1`, [ids.rx.id]), /no se modifica/);
});

test('verificación pública: datos no sensibles y estado actual de la receta', async () => {
  const v = await t.asApp({}, (c) => c.query('SELECT * FROM public_verify_prescription($1)', [ids.rx.verification_code]));
  assert.equal(v.rowCount, 1);
  assert.equal(v.rows[0].status, 'CANCELADA');
  assert.equal(v.rows[0].patient_initials, 'U.X.');
  assert.deepEqual(Object.keys(v.rows[0]).sort(),
    ['clinic_name', 'folio', 'has_controlled', 'issued_at', 'patient_initials', 'prescriber_license', 'prescriber_name', 'status']);
  assert.equal((await t.asApp({}, (c) => c.query('SELECT * FROM public_verify_prescription($1)', ['no-existe']))).rowCount, 0);
});

test('medicamentos: los ve todo el equipo (D5); los registra y cambia solo psiquiatría del equipo', async () => {
  const add = (u, r) => as(u, r,
    `INSERT INTO patient_medications(clinic_id,patient_id,generic_name,dose,source,external_prescriber,created_by)
     VALUES ($1,$2,'Sertralina','50 mg','EXTERNO','Dr. Externo',$3) RETURNING id`, [ids.clinic, ids.p1, u]);
  const { rows: [m] } = await add(ids.perez, 'PSIQUIATRIA');
  await assert.rejects(add(ids.ana, 'PSICOLOGIA'), /row-level security/);
  await assert.rejects(add(ids.soto, 'PSIQUIATRIA'), /row-level security/);
  for (const [u, r, n] of [[ids.ana, 'PSICOLOGIA', 1], [ids.perez, 'PSIQUIATRIA', 1], [ids.dir, 'DIRECCION', 1], [ids.rec, 'RECEPCION', 0], [ids.soto, 'PSIQUIATRIA', 0]]) {
    assert.equal(await count(u, r, 'patient_medications'), n, `medicamentos para ${r}`);
  }
  // De una receta requiere el vínculo
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `INSERT INTO patient_medications(clinic_id,patient_id,generic_name,source,created_by) VALUES ($1,$2,'Litio','RECETA',$3)`,
    [ids.clinic, ids.p1, ids.perez]), /check constraint/);
  // La dosis no se edita: se suspende y se registra otro esquema
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE patient_medications SET dose='100 mg' WHERE id=$1`, [m.id]), /suspende este registro/);
  assert.equal((await as(ids.ana, 'PSICOLOGIA', `UPDATE patient_medications SET status='SUSPENDIDO', ended_on=current_date WHERE id=$1`, [m.id])).rowCount, 0);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE patient_medications SET status='SUSPENDIDO' WHERE id=$1`, [m.id]), /check constraint/);
  await as(ids.perez, 'PSIQUIATRIA', `UPDATE patient_medications SET status='SUSPENDIDO', ended_on=current_date, status_reason='Efectos adversos' WHERE id=$1`, [m.id]);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE patient_medications SET status='ACTIVO', ended_on=NULL WHERE id=$1`, [m.id]), /ya no está activo/);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', `DELETE FROM patient_medications WHERE id=$1`, [m.id]).catch((e) => e.message)), 'permission denied for table patient_medications');
});

test('estudios: solicita psiquiatría; resultado lo registra el equipo; solo quien solicitó o Dirección cancela', async () => {
  const s1 = await newStudy(ids.perez);
  await assert.rejects(newStudy(ids.ana, 'PSICOLOGIA'), /row-level security/);
  await assert.rejects(newStudy(ids.soto), /row-level security/);
  for (const [u, r, n] of [[ids.ana, 'PSICOLOGIA', 1], [ids.dir, 'DIRECCION', 1], [ids.rec, 'RECEPCION', 0], [ids.soto, 'PSIQUIATRIA', 0]]) {
    assert.equal(await count(u, r, 'medical_studies'), n, `estudios para ${r}`);
  }
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE medical_studies SET name='Otro' WHERE id=$1`, [s1]), /no se modifica/);
  await assert.rejects(as(ids.ana, 'PSICOLOGIA',
    `UPDATE medical_studies SET status='CANCELADO', cancelled_at=now(), cancel_reason='x' WHERE id=$1`, [s1]), /Solo quien solicitó/);
  // La psicóloga registra el resultado que el paciente le trajo
  await as(ids.ana, 'PSICOLOGIA',
    `UPDATE medical_studies SET status='CON_RESULTADO', result_at=now(), result_by=$2, result_date=current_date, result_summary_enc='v1:r' WHERE id=$1`, [s1, ids.ana]);
  await as(ids.ana, 'PSICOLOGIA',
    `INSERT INTO study_files(clinic_id,study_id,patient_id,filename,mime_type,size_bytes,sha256,content_enc,uploaded_by)
     VALUES ($1,$2,$3,'bh.pdf','application/pdf',3,'h','\\x01',$4)`, [ids.clinic, s1, ids.p1, ids.ana]);
  await assert.rejects(as(ids.ana, 'PSICOLOGIA',
    `INSERT INTO study_files(clinic_id,study_id,patient_id,filename,mime_type,size_bytes,sha256,content_enc,uploaded_by)
     VALUES ($1,$2,$3,'x.exe','application/x-msdownload',3,'h','\\x01',$4)`, [ids.clinic, s1, ids.p1, ids.ana]), /check constraint/);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'study_files'), 1);
  assert.equal(await count(ids.rec, 'RECEPCION', 'study_files'), 0);
  await assert.rejects(t.owner.query(`DELETE FROM study_files`), /solo inserción/);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `UPDATE medical_studies SET status='CANCELADO', cancelled_at=now(), result_at=NULL WHERE id=$1`, [s1]), /no permitido/);
  // Dirección cancela uno pendiente; ya no se reabre ni se borra
  const s2 = await newStudy(ids.perez);
  await as(ids.dir, 'DIRECCION', `UPDATE medical_studies SET status='CANCELADO', cancelled_at=now(), cancel_reason='Duplicado' WHERE id=$1`, [s2]);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE medical_studies SET status='SOLICITADO', cancelled_at=NULL WHERE id=$1`, [s2]), /no permitido/);
  await assert.rejects(t.owner.query(`DELETE FROM medical_studies WHERE id=$1`, [s2]), /solo inserción/);
});

test('D11: tras el alta, psiquiatría conserva la lectura pero ya no emite ni registra', async () => {
  await t.owner.query(`UPDATE care_assignments SET status='ALTA', ended_on=current_date WHERE id=$1`, [ids.aPerez]);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'prescriptions'), 1);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'medical_studies'), 2);
  await assert.rejects(newRx(ids.perez), /row-level security/);
  await assert.rejects(newStudy(ids.perez), /row-level security/);
});
