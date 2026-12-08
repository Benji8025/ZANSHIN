// Fase 2: capa clínica, notas firmadas, adendas y compartición (D1, D4, D5, D11).
// Se ejecuta como `clinica_app`: si la API tuviera un error, esto es lo que la base aún impide.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers.mjs';

let t, ids = {};
const ctx = (user, roles) => ({ user, roles, clinic: ids.clinic });
const as = (user, roles, sql, params = []) => t.asApp(ctx(user, roles), (c) => c.query(sql, params));

before(async () => {
  t = await createTestDb('clinica_clinica_test');
  const { one } = t;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica') RETURNING id`);
  const user = (e) => one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [ids.clinic, e]);
  ids.dir = await user('dir@x.mx');
  ids.rec = await user('rec@x.mx');
  ids.ana = await user('ana@x.mx');     // psicóloga de p1
  ids.perez = await user('perez@x.mx'); // psiquiatra de p1
  ids.luis = await user('luis@x.mx');   // psicólogo de p2, ajeno a p1
  ids.p1 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Uno','X') RETURNING id`, [ids.clinic]);
  ids.p2 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Dos','X') RETURNING id`, [ids.clinic]);
  const assign = (p, u, d) => one(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,$4) RETURNING id`,
    [ids.clinic, p, u, d]);
  ids.aAna = await assign(ids.p1, ids.ana, 'PSICOLOGIA');
  await assign(ids.p1, ids.perez, 'PSIQUIATRIA');
  await assign(ids.p2, ids.luis, 'PSICOLOGIA');
});
after(() => t.drop());

const newNote = (author, patient) => as(author, 'PSICOLOGIA',
  `INSERT INTO clinical_notes(clinic_id,patient_id,author_id,session_date,content_enc) VALUES ($1,$2,$3,current_date,'v1:cifrado') RETURNING id`,
  [ids.clinic, patient, author]).then((r) => r.rows[0].id);
const sign = (id, author) => as(author, 'PSICOLOGIA',
  `UPDATE clinical_notes SET status='FIRMADA', signed_at=now(), content_hash='abc' WHERE id=$1`, [id]);
const visibleNotes = (user, roles) => as(user, roles, 'SELECT id FROM clinical_notes').then((r) => r.rows.map((x) => x.id));

test('capa compartida: la lee el equipo tratante y Dirección; Recepción y ajenos no', async () => {
  await as(ids.ana, 'PSICOLOGIA', `INSERT INTO clinical_summaries(patient_id,clinic_id,data_enc,updated_by) VALUES ($1,$2,'v1:x',$3)`,
    [ids.p1, ids.clinic, ids.ana]);
  await as(ids.perez, 'PSIQUIATRIA', `INSERT INTO diagnoses(clinic_id,patient_id,code,description,diagnosed_by) VALUES ($1,$2,'F32.1','Episodio depresivo moderado',$3)`,
    [ids.clinic, ids.p1, ids.perez]);
  for (const [u, r, n] of [[ids.ana, 'PSICOLOGIA', 1], [ids.perez, 'PSIQUIATRIA', 1], [ids.dir, 'DIRECCION', 1], [ids.rec, 'RECEPCION', 0], [ids.luis, 'PSICOLOGIA', 0]]) {
    assert.equal((await as(u, r, 'SELECT 1 FROM clinical_summaries')).rowCount, n, `ficha para ${r}`);
    assert.equal((await as(u, r, 'SELECT 1 FROM diagnoses')).rowCount, n, `diagnósticos para ${r}`);
  }
  await assert.rejects(as(ids.luis, 'PSICOLOGIA', `INSERT INTO diagnoses(clinic_id,patient_id,code,description,diagnosed_by) VALUES ($1,$2,'F41.1','Ansiedad generalizada',$3)`,
    [ids.clinic, ids.p1, ids.luis]), /row-level security/);
});

test('notas: el borrador solo lo ve su autor; firmada la ve también Dirección, no el resto del equipo', async () => {
  ids.n1 = await newNote(ids.ana, ids.p1);
  assert.deepEqual(await visibleNotes(ids.ana, 'PSICOLOGIA'), [ids.n1]);
  assert.deepEqual(await visibleNotes(ids.dir, 'DIRECCION'), []);
  await sign(ids.n1, ids.ana);
  assert.deepEqual(await visibleNotes(ids.dir, 'DIRECCION'), [ids.n1]);
  assert.deepEqual(await visibleNotes(ids.perez, 'PSIQUIATRIA'), []);   // mismo equipo, pero notas detalladas ajenas
  assert.deepEqual(await visibleNotes(ids.rec, 'RECEPCION'), []);
  // Nadie escribe notas a nombre de otro ni de pacientes que no atiende
  await assert.rejects(newNote(ids.luis, ids.p1), /row-level security/);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA',
    `INSERT INTO clinical_notes(clinic_id,patient_id,author_id,session_date,content_enc) VALUES ($1,$2,$3,current_date,'v1:x')`,
    [ids.clinic, ids.p1, ids.ana]), /row-level security/);
});

test('D1: una nota firmada no se modifica ni se borra, ni siquiera como dueño de la base', async () => {
  await assert.rejects(t.owner.query(`UPDATE clinical_notes SET content_enc='v1:otro' WHERE id=$1`, [ids.n1]), /firmada no se puede modificar/);
  await assert.rejects(t.owner.query(`DELETE FROM clinical_notes WHERE id=$1`, [ids.n1]), /firmada no se puede borrar/);
  // El borrador sí se puede descartar
  const draft = await newNote(ids.ana, ids.p1);
  assert.equal((await as(ids.ana, 'PSICOLOGIA', 'DELETE FROM clinical_notes WHERE id=$1', [draft])).rowCount, 1);
});

test('adendas: solo el autor de la nota firmada; son de solo inserción', async () => {
  const add = (u, r) => as(u, r, `INSERT INTO note_addenda(clinic_id,note_id,patient_id,author_id,content_enc,content_hash) VALUES ($1,$2,$3,$4,'v1:a','h') RETURNING id`,
    [ids.clinic, ids.n1, ids.p1, u]);
  const { rows: [a] } = await add(ids.ana, 'PSICOLOGIA');
  await assert.rejects(add(ids.perez, 'PSIQUIATRIA'), /row-level security/);
  await assert.rejects(t.owner.query(`UPDATE note_addenda SET content_enc='x' WHERE id=$1`, [a.id]), /solo inserción/);
  assert.equal((await as(ids.dir, 'DIRECCION', 'SELECT 1 FROM note_addenda')).rowCount, 1);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', 'SELECT 1 FROM note_addenda')).rowCount, 0);
});

test('D4: solicitud → propuesta del autor → aprobación de Dirección → acceso con vigencia', async () => {
  // Pérez (mismo equipo) solicita las notas de Ana
  const { rows: [s] } = await as(ids.perez, 'PSIQUIATRIA',
    `INSERT INTO note_shares(clinic_id,patient_id,author_id,grantee_id,status,requested_by,request_reason)
     VALUES ($1,$2,$3,$4,'SOLICITADA',$4,'Ajuste de medicación') RETURNING id`, [ids.clinic, ids.p1, ids.ana, ids.perez]);
  // Luis, ajeno al paciente, no puede ni solicitar
  await assert.rejects(as(ids.luis, 'PSICOLOGIA',
    `INSERT INTO note_shares(clinic_id,patient_id,author_id,grantee_id,status,requested_by) VALUES ($1,$2,$3,$4,'SOLICITADA',$4)`,
    [ids.clinic, ids.p1, ids.ana, ids.luis]), /row-level security/);
  // Pérez no puede convertir su propia solicitud en propuesta (la RLS ni le deja ver la fila para editarla)
  const self = await as(ids.perez, 'PSIQUIATRIA',
    `UPDATE note_shares SET status='PROPUESTA', scope='TODAS', valid_until=now()+interval '30 days' WHERE id=$1`, [s.id]);
  assert.equal(self.rowCount, 0);
  // Dirección no aprueba lo que el autor aún no propone
  await assert.rejects(as(ids.dir, 'DIRECCION', `UPDATE note_shares SET status='APROBADA', decided_by=$2 WHERE id=$1`, [s.id, ids.dir]), /no permitido/);
  // El autor la convierte en propuesta; Dirección aprueba
  await as(ids.ana, 'PSICOLOGIA', `UPDATE note_shares SET status='PROPUESTA', scope='TODAS', valid_until=now()+interval '30 days', proposed_at=now() WHERE id=$1`, [s.id]);
  assert.deepEqual(await visibleNotes(ids.perez, 'PSIQUIATRIA'), []);   // propuesta aún no da acceso
  await assert.rejects(as(ids.dir, 'DIRECCION', `UPDATE note_shares SET status='APROBADA', decided_by=$2, valid_until=now()+interval '300 days' WHERE id=$1`, [s.id, ids.dir]),
    /tal como está/);
  await as(ids.dir, 'DIRECCION', `UPDATE note_shares SET status='APROBADA', decided_by=$2, decided_at=now() WHERE id=$1`, [s.id, ids.dir]);
  assert.deepEqual(await visibleNotes(ids.perez, 'PSIQUIATRIA'), [ids.n1]);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', 'SELECT 1 FROM note_addenda')).rowCount, 1);
  // Los borradores de Ana nunca se comparten
  const draft = await newNote(ids.ana, ids.p1);
  assert.ok(!(await visibleNotes(ids.perez, 'PSIQUIATRIA')).includes(draft));
  // Al vencer, se pierde el acceso sin que nadie haga nada
  await t.owner.query(`ALTER TABLE note_shares DISABLE TRIGGER note_shares_transition`);
  await t.owner.query(`UPDATE note_shares SET valid_until = now() - interval '1 minute' WHERE id=$1`, [s.id]);
  await t.owner.query(`ALTER TABLE note_shares ENABLE TRIGGER note_shares_transition`);
  assert.deepEqual(await visibleNotes(ids.perez, 'PSIQUIATRIA'), []);
  ids.share = s.id;
});

test('D4: el autor no se aprueba a sí mismo; las concesiones se revocan, no se borran', async () => {
  const { rows: [s] } = await as(ids.ana, 'PSICOLOGIA',
    `INSERT INTO note_shares(clinic_id,patient_id,author_id,grantee_id,status,scope,note_ids,valid_until,requested_by,proposed_at)
     VALUES ($1,$2,$3,$4,'PROPUESTA','SELECCION',ARRAY[$5::uuid],now()+interval '7 days',$3,now()) RETURNING id`,
    [ids.clinic, ids.p1, ids.ana, ids.perez, ids.n1]);
  await assert.rejects(as(ids.ana, 'PSICOLOGIA', `UPDATE note_shares SET status='APROBADA', decided_by=$2 WHERE id=$1`, [s.id, ids.ana]), /no permitido/);
  await as(ids.ana, 'PSICOLOGIA', `UPDATE note_shares SET status='REVOCADA', revoked_by=$2, revoked_at=now() WHERE id=$1`, [s.id, ids.ana]);
  await assert.rejects(t.owner.query(`DELETE FROM note_shares WHERE id=$1`, [s.id]), /solo inserción/);
});

test('D11: tras el alta, el autor conserva la lectura de sus notas pero ya no escribe', async () => {
  await t.owner.query(`UPDATE care_assignments SET status='ALTA', ended_on=current_date WHERE id=$1`, [ids.aAna]);
  assert.ok((await visibleNotes(ids.ana, 'PSICOLOGIA')).includes(ids.n1));
  await assert.rejects(newNote(ids.ana, ids.p1), /row-level security/);
  assert.equal((await as(ids.ana, 'PSICOLOGIA', 'SELECT 1 FROM clinical_summaries')).rowCount, 1);   // ficha en lectura
  const upd = await as(ids.ana, 'PSICOLOGIA', `UPDATE clinical_summaries SET risk_level='ALTO', updated_by=$2 WHERE patient_id=$1`, [ids.p1, ids.ana]);
  assert.equal(upd.rowCount, 0);
  await assert.rejects(as(ids.ana, 'PSICOLOGIA',
    `INSERT INTO note_addenda(clinic_id,note_id,patient_id,author_id,content_enc,content_hash) VALUES ($1,$2,$3,$4,'v1:a','h')`,
    [ids.clinic, ids.n1, ids.p1, ids.ana]), /row-level security/);
});

test('avisos: cada quien ve solo los suyos y solo puede marcarlos como leídos', async () => {
  // Sin RETURNING: quien crea el aviso de otro no puede leerlo.
  await as(ids.ana, 'PSICOLOGIA', `INSERT INTO notifications(clinic_id,user_id,kind,title,link) VALUES ($1,$2,'X','Hola','/compartir')`, [ids.clinic, ids.perez]);
  const n = { id: await t.one('SELECT id FROM notifications LIMIT 1') };
  assert.equal((await as(ids.ana, 'PSICOLOGIA', 'SELECT 1 FROM notifications')).rowCount, 0);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', 'SELECT 1 FROM notifications')).rowCount, 1);
  await assert.rejects(as(ids.perez, 'PSIQUIATRIA', `UPDATE notifications SET title='otro' WHERE id=$1`, [n.id]), /marcar el aviso/);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', `UPDATE notifications SET read_at=now() WHERE id=$1`, [n.id])).rowCount, 1);
});
