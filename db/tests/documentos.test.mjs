// Fase 4: psicometría, informes de evaluación, cartas (D3) y consentimientos (D6).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers.mjs';

let t, ids = {};
const as = (user, roles, sql, params = []) => t.asApp({ user, roles, clinic: ids.clinic }, (c) => c.query(sql, params));
const count = async (u, r, table) => (await as(u, r, `SELECT 1 FROM ${table}`)).rowCount;

before(async () => {
  t = await createTestDb('clinica_docs_test');
  const { one } = t;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica') RETURNING id`);
  await t.owner.query('SELECT default_document_templates($1)', [ids.clinic]);
  const user = (e) => one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [ids.clinic, e]);
  ids.dir = await user('dir@x.mx');
  ids.rec = await user('rec@x.mx');
  ids.ana = await user('ana@x.mx');
  ids.perez = await user('perez@x.mx');
  ids.luis = await user('luis@x.mx');
  ids.p1 = await one(`INSERT INTO patients(clinic_id,first_name,last_name,birth_date) VALUES ($1,'Adulto','X','1990-01-01') RETURNING id`, [ids.clinic]);
  ids.kid = await one(`INSERT INTO patients(clinic_id,first_name,last_name,birth_date) VALUES ($1,'Menor','X',current_date - interval '10 years') RETURNING id`, [ids.clinic]);
  const assign = (p, u, d) => one(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,$4) RETURNING id`, [ids.clinic, p, u, d]);
  ids.aAna = await assign(ids.p1, ids.ana, 'PSICOLOGIA');
  await assign(ids.p1, ids.perez, 'PSIQUIATRIA');
  await assign(ids.kid, ids.ana, 'PSICOLOGIA');
  ids.mom = await one(`INSERT INTO patient_guardians(clinic_id,patient_id,full_name,relationship,phone) VALUES ($1,$2,'Mamá X','madre','5512345678') RETURNING id`, [ids.clinic, ids.kid]);
  ids.uncle = await one(`INSERT INTO patient_guardians(clinic_id,patient_id,full_name,relationship,signs_consents,phone) VALUES ($1,$2,'Tío X','tío',false,'5512345679') RETURNING id`, [ids.clinic, ids.kid]);
});
after(() => t.drop());

test('psicometría: la aplica el equipo; la ve todo el equipo (D5); se anula, no se edita ni se borra', async () => {
  const add = (u, r) => as(u, r, `INSERT INTO psychometric_results(clinic_id,patient_id,administered_by,instrument,instrument_name,administered_on,total_score,severity,data_enc)
    VALUES ($1,$2,$3,'PHQ9','PHQ-9',current_date,12,'Moderada','v1:x') RETURNING id`, [ids.clinic, ids.p1, u]);
  const { rows: [r] } = await add(ids.ana, 'PSICOLOGIA');
  await assert.rejects(add(ids.luis, 'PSICOLOGIA'), /row-level security/);
  await assert.rejects(add(ids.rec, 'RECEPCION'), /row-level security/);
  for (const [u, role, n] of [[ids.perez, 'PSIQUIATRIA', 1], [ids.dir, 'DIRECCION', 1], [ids.rec, 'RECEPCION', 0], [ids.luis, 'PSICOLOGIA', 0]]) {
    assert.equal(await count(u, role, 'psychometric_results'), n, role);
  }
  await assert.rejects(t.owner.query(`UPDATE psychometric_results SET total_score=3 WHERE id=$1`, [r.id]), /solo se puede anular/);
  await assert.rejects(t.owner.query(`DELETE FROM psychometric_results WHERE id=$1`, [r.id]), /no se borra/);
  assert.equal((await as(ids.perez, 'PSIQUIATRIA', `UPDATE psychometric_results SET status='ANULADA', voided_at=now(), voided_by=$2, void_reason='x' WHERE id=$1`, [r.id, ids.perez])).rowCount, 0);
  await as(ids.ana, 'PSICOLOGIA', `UPDATE psychometric_results SET status='ANULADA', voided_at=now(), voided_by=$2, void_reason='Capturé otro paciente' WHERE id=$1`, [r.id, ids.ana]);
});

test('informes: el borrador es del autor; firmado lo ve el equipo y ya no cambia', async () => {
  const { rows: [r] } = await as(ids.ana, 'PSICOLOGIA',
    `INSERT INTO evaluation_reports(clinic_id,patient_id,author_id,title,content_enc) VALUES ($1,$2,$3,'Evaluación inicial','v1:x') RETURNING id`, [ids.clinic, ids.p1, ids.ana]);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'evaluation_reports'), 0);
  assert.equal(await count(ids.dir, 'DIRECCION', 'evaluation_reports'), 0);
  await as(ids.ana, 'PSICOLOGIA', `UPDATE evaluation_reports SET status='FIRMADA', signed_at=now(), content_hash='h', folio='EVA-1' WHERE id=$1`, [r.id]);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'evaluation_reports'), 1);
  assert.equal(await count(ids.dir, 'DIRECCION', 'evaluation_reports'), 1);
  assert.equal(await count(ids.rec, 'RECEPCION', 'evaluation_reports'), 0);
  await assert.rejects(t.owner.query(`UPDATE evaluation_reports SET title='otro' WHERE id=$1`, [r.id]), /firmado no se puede modificar/);
  await assert.rejects(t.owner.query(`DELETE FROM evaluation_reports WHERE id=$1`, [r.id]), /firmado no se puede borrar/);
});

const newLetter = (by, role, signer, patient = ids.p1) => as(by, role,
  `INSERT INTO letters(clinic_id,patient_id,kind,title,signer_id,requested_by,body_enc) VALUES ($1,$2,'CONSTANCIA_ASISTENCIA','Constancia',$3,$4,'v1:x') RETURNING id`,
  [ids.clinic, patient, signer, by]).then((r) => r.rows[0].id);
const approve = (id, u, role) => as(u, role,
  `UPDATE letters SET status='APROBADA', approved_at=now(), folio='CAR-'||left(md5(random()::text),6), content_hash='h', verification_code=md5(random()::text),
   signer_name='Psic. Ana', signer_license='123', patient_initials='A.X.' WHERE id=$1`, [id]);

test('cartas (D3): Recepción solicita, solo el firmante aprueba, Recepción entrega', async () => {
  await assert.rejects(newLetter(ids.rec, 'RECEPCION', ids.luis), /row-level security/);   // Luis no atiende al paciente
  const l = await newLetter(ids.rec, 'RECEPCION', ids.ana);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'letters'), 0);       // el resto del equipo no la ve
  assert.equal(await count(ids.ana, 'PSICOLOGIA', 'letters'), 1);
  await assert.rejects(approve(l, ids.rec, 'RECEPCION'), /Solo el profesional firmante/);
  await assert.rejects(approve(l, ids.dir, 'DIRECCION'), /Solo el profesional firmante/);
  await approve(l, ids.ana, 'PSICOLOGIA');
  await assert.rejects(as(ids.ana, 'PSICOLOGIA', `UPDATE letters SET body_enc='v1:otro' WHERE id=$1`, [l]), /no se modifica/);
  await assert.rejects(as(ids.ana, 'PSICOLOGIA',
    `UPDATE letters SET status='ENTREGADA', delivered_at=now(), delivered_by=$2, delivery_method='IMPRESA' WHERE id=$1`, [l, ids.ana]), /Recepción/);
  await as(ids.rec, 'RECEPCION', `UPDATE letters SET status='ENTREGADA', delivered_at=now(), delivered_by=$2, delivery_method='IMPRESA', delivered_to='Paciente' WHERE id=$1`, [l, ids.rec]);
  assert.equal((await t.asApp({}, (c) => c.query('SELECT 1 FROM letters'))).rowCount, 0);   // sin sesión no se lee la tabla…
  const code = (await t.owner.query('SELECT verification_code FROM letters WHERE id=$1', [l])).rows[0].verification_code;
  const pub = await t.asApp({}, (c) => c.query('SELECT * FROM public_verify_letter($1)', [code]));
  assert.equal(pub.rows[0].status, 'ENTREGADA');       // …pero la verificación pública sí responde
  await assert.rejects(t.owner.query(`DELETE FROM letters WHERE id=$1`, [l]), /no se borra/);
  await assert.rejects(as(ids.rec, 'RECEPCION', `UPDATE letters SET status='CANCELADA', cancelled_at=now(), cancelled_by=$2 WHERE id=$1`, [l, ids.rec]), /firmante o Dirección/);
  await as(ids.dir, 'DIRECCION', `UPDATE letters SET status='CANCELADA', cancelled_at=now(), cancelled_by=$2, cancel_reason='Datos erróneos' WHERE id=$1`, [l, ids.dir]);
  await assert.rejects(as(ids.dir, 'DIRECCION', `UPDATE letters SET status='ENTREGADA' WHERE id=$1`, [l]), /ya no cambia/);
});

test('cartas: tras el alta, el profesional aún firma la carta de alta (D11 no lo impide)', async () => {
  await t.owner.query(`UPDATE care_assignments SET status='ALTA', ended_on=current_date WHERE id=$1`, [ids.aAna]);
  const l = await newLetter(ids.rec, 'RECEPCION', ids.ana);
  await approve(l, ids.ana, 'PSICOLOGIA');
  await t.owner.query(`UPDATE care_assignments SET status='ACTIVO', ended_on=NULL WHERE id=$1`, [ids.aAna]);
});

const tpl = (kind) => t.owner.query('SELECT id FROM consent_templates WHERE kind=$1 AND active', [kind]).then((r) => r.rows[0].id);
const sign = (by, role, patient, signer, guardian = null) => tpl('TRATAMIENTO_PSICOLOGICO').then((tid) => as(by, role,
  `INSERT INTO consents(clinic_id,patient_id,template_id,kind,title,body,signer_kind,guardian_id,signer_name,signature_enc,signature_sha256,document_hash,collected_by)
   VALUES ($1,$2,$3,'TRATAMIENTO_PSICOLOGICO','C','texto',$4,$5,'Firmante','\\x89','s','d',$6) RETURNING id`,
  [ids.clinic, patient, tid, signer, guardian, by]));

test('consentimientos (D6): un menor no firma; firma un tutor autorizado', async () => {
  await assert.rejects(sign(ids.rec, 'RECEPCION', ids.kid, 'PACIENTE'), /menor de edad/);
  await assert.rejects(sign(ids.rec, 'RECEPCION', ids.kid, 'TUTOR', ids.uncle), /no está autorizado/);
  const { rows: [c] } = await sign(ids.rec, 'RECEPCION', ids.kid, 'TUTOR', ids.mom);
  await sign(ids.ana, 'PSICOLOGIA', ids.p1, 'PACIENTE');
  await assert.rejects(sign(ids.luis, 'PSICOLOGIA', ids.p1, 'PACIENTE'), /row-level security/);
  assert.equal(await count(ids.ana, 'PSICOLOGIA', 'consents'), 2);
  assert.equal(await count(ids.perez, 'PSIQUIATRIA', 'consents'), 1);
  assert.equal(await count(ids.luis, 'PSICOLOGIA', 'consents'), 0);
  await assert.rejects(t.owner.query(`UPDATE consents SET body='otro' WHERE id=$1`, [c.id]), /solo se puede revocar/);
  await assert.rejects(t.owner.query(`DELETE FROM consents WHERE id=$1`, [c.id]), /no se borra/);
  await as(ids.rec, 'RECEPCION', `UPDATE consents SET status='REVOCADO', revoked_at=now(), revoked_by=$2, revoke_reason='Lo pidió la madre' WHERE id=$1`, [c.id, ids.rec]);
});

test('plantillas de consentimiento: el texto no cambia; se crea otra versión', async () => {
  const id = await tpl('TELECONSULTA');
  await assert.rejects(as(ids.dir, 'DIRECCION', `UPDATE consent_templates SET body='otro texto más largo de veinte' WHERE id=$1`, [id]), /versión nueva/);
  await assert.rejects(as(ids.rec, 'RECEPCION', `INSERT INTO consent_templates(clinic_id,kind,version,title,body) VALUES ($1,'TELECONSULTA',2,'Teleconsulta','texto suficientemente largo')`, [ids.clinic]), /row-level security/);
  await as(ids.dir, 'DIRECCION', `UPDATE consent_templates SET active=false WHERE id=$1`, [id]);
  await as(ids.dir, 'DIRECCION', `INSERT INTO consent_templates(clinic_id,kind,version,title,body) VALUES ($1,'TELECONSULTA',2,'Teleconsulta','texto suficientemente largo')`, [ids.clinic]);
});
