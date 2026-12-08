// Fase 1: pacientes, tutores, status, agenda. Se ejecuta como `clinica_app`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers.mjs';

let t, ids = {};
const ctx = (user, roles) => ({ user, roles, clinic: ids.clinic });

before(async () => {
  t = await createTestDb('clinica_agenda_test');
  const { one, owner } = t;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica') RETURNING id`);
  const user = (e) => one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [ids.clinic, e]);
  ids.rec = await user('rec@x.mx');
  ids.psi1 = await user('psi1@x.mx');
  ids.psi2 = await user('psi2@x.mx');
  ids.p1 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Uno','X') RETURNING id`, [ids.clinic]);
  ids.p2 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Dos','X') RETURNING id`, [ids.clinic]);
  ids.a1 = await one(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,'PSICOLOGIA') RETURNING id`,
    [ids.clinic, ids.p1, ids.psi1]);
  await owner.query(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,'PSICOLOGIA')`,
    [ids.clinic, ids.p2, ids.psi2]);
  ids.room = await one(`INSERT INTO rooms(clinic_id,name) VALUES ($1,'Consultorio 1') RETURNING id`, [ids.clinic]);
  ids.svc = await one(`INSERT INTO service_types(clinic_id,name,discipline,duration_minutes) VALUES ($1,'Sesión','PSICOLOGIA',50) RETURNING id`, [ids.clinic]);
});
after(() => t.drop());

const appt = (patient, prof, from, to, room = null, modality = 'EN_LINEA') => c => c.query(
  `INSERT INTO appointments(clinic_id,patient_id,professional_id,service_type_id,room_id,period,modality)
   VALUES ($1,$2,$3,$4,$5,tstzrange($6,$7),$8) RETURNING id`,
  [ids.clinic, patient, prof, ids.svc, room, from, to, modality]).then(r => r.rows[0].id);

test('Recepción agenda para cualquier profesional; no se permiten empalmes', async () => {
  ids.ap1 = await t.asApp(ctx(ids.rec, 'RECEPCION'), appt(ids.p1, ids.psi1, '2027-01-11 10:00-06', '2027-01-11 10:50-06', ids.room, 'PRESENCIAL'));
  // mismo profesional, horario encimado
  await assert.rejects(t.asApp(ctx(ids.rec, 'RECEPCION'), appt(ids.p2, ids.psi1, '2027-01-11 10:30-06', '2027-01-11 11:20-06')),
    /appointments_no_overlap_professional/);
  // mismo consultorio, otro profesional
  await assert.rejects(t.asApp(ctx(ids.rec, 'RECEPCION'), appt(ids.p2, ids.psi2, '2027-01-11 10:30-06', '2027-01-11 11:20-06', ids.room, 'PRESENCIAL')),
    /appointments_no_overlap_room/);
  // contigua (termina 10:50, empieza 10:50) sí se permite
  await t.asApp(ctx(ids.rec, 'RECEPCION'), appt(ids.p2, ids.psi1, '2027-01-11 10:50-06', '2027-01-11 11:40-06'));
});

test('una cita cancelada libera el horario', async () => {
  await t.owner.query(`UPDATE appointments SET status='CANCELO' WHERE id=$1`, [ids.ap1]);
  await t.asApp(ctx(ids.rec, 'RECEPCION'), appt(ids.p1, ids.psi2, '2027-01-11 10:00-06', '2027-01-11 10:50-06', ids.room, 'PRESENCIAL'));
});

test('cada profesional ve SOLO su agenda', async () => {
  const rows = await t.asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT professional_id FROM appointments').then(r => r.rows));
  assert.ok(rows.length > 0);
  assert.ok(rows.every(r => r.professional_id === ids.psi2));
});

test('un profesional solo agenda a pacientes de su equipo tratante, y solo en su agenda', async () => {
  await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), appt(ids.p1, ids.psi1, '2027-01-12 09:00-06', '2027-01-12 09:50-06'));
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), appt(ids.p2, ids.psi1, '2027-01-12 12:00-06', '2027-01-12 12:50-06')),
    /row-level security/);
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), appt(ids.p1, ids.psi2, '2027-01-12 12:00-06', '2027-01-12 12:50-06')),
    /row-level security/);
});

test('el clínico cambia el status de su paciente pero no sus datos administrativos', async () => {
  const n = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'),
    c => c.query(`UPDATE patients SET global_status='ACTIVO' WHERE id=$1`, [ids.p1]).then(r => r.rowCount));
  assert.equal(n, 1);
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'),
    c => c.query(`UPDATE patients SET phone='555' WHERE id=$1`, [ids.p1])), /datos administrativos/);
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'),
    c => c.query(`UPDATE care_assignments SET professional_id=$2 WHERE id=$1`, [ids.a1, ids.psi2])), /solo puede cambiar el status/);
});

test('tutores: visibles para Recepción y equipo tratante; solo Recepción/Dirección los crean', async () => {
  await t.asApp(ctx(ids.rec, 'RECEPCION'), c => c.query(
    `INSERT INTO patient_guardians(clinic_id,patient_id,full_name,relationship,phone) VALUES ($1,$2,'Mamá','madre','5511111111')`,
    [ids.clinic, ids.p1]));
  const seen1 = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM patient_guardians').then(r => r.rowCount));
  const seen2 = await t.asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM patient_guardians').then(r => r.rowCount));
  assert.equal(seen1, 1);
  assert.equal(seen2, 0);
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query(
    `INSERT INTO patient_guardians(clinic_id,patient_id,full_name,relationship,phone) VALUES ($1,$2,'X','tío','1')`,
    [ids.clinic, ids.p1])), /row-level security/);
});

test('el profesional no ve recordatorios de citas ajenas', async () => {
  const { rows: [a] } = await t.owner.query(`SELECT id FROM appointments WHERE professional_id=$1 LIMIT 1`, [ids.psi2]);
  await t.asApp(ctx(ids.rec, 'RECEPCION'), c => c.query(
    `INSERT INTO reminders(clinic_id,appointment_id,channel,recipient_kind,recipient_name,recipient_contact,message)
     VALUES ($1,$2,'WHATSAPP','PACIENTE','Dos','5500000000','Hola')`, [ids.clinic, a.id]));
  const n1 = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM reminders').then(r => r.rowCount));
  const n2 = await t.asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM reminders').then(r => r.rowCount));
  assert.equal(n1, 0);
  assert.equal(n2, 1);
});

test('tras el ALTA o la BAJA el profesional lee al paciente pero no lo modifica', async () => {
  await t.owner.query(`UPDATE care_assignments SET status='ALTA', ended_on=current_date WHERE id=$1`, [ids.a1]);
  const seen = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT id FROM patients').then(r => r.rows));
  assert.deepEqual(seen.map(r => r.id), [ids.p1]);
  const guardians = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT 1 FROM patient_guardians').then(r => r.rowCount));
  assert.equal(guardians, 1);
  const n = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'),
    c => c.query(`UPDATE patients SET global_status='ACTIVO' WHERE id=$1`, [ids.p1]).then(r => r.rowCount));
  assert.equal(n, 0);
  await assert.rejects(t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), appt(ids.p1, ids.psi1, '2027-02-01 09:00-06', '2027-02-01 09:50-06')),
    /row-level security/);

  await t.owner.query(`UPDATE care_assignments SET status='BAJA' WHERE id=$1`, [ids.a1]);
  const afterBaja = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'), c => c.query('SELECT id FROM patients').then(r => r.rows));
  assert.deepEqual(afterBaja.map(r => r.id), [ids.p1]);
  const m = await t.asApp(ctx(ids.psi1, 'PSICOLOGIA'),
    c => c.query(`UPDATE patients SET global_status='ACTIVO' WHERE id=$1`, [ids.p1]).then(r => r.rowCount));
  assert.equal(m, 0);

  // Una asignación abierta (en pausa) no es "anterior": sigue con acceso normal; sin asignación, nada.
  const never = await t.asApp(ctx(ids.psi2, 'PSICOLOGIA'), c => c.query('SELECT id FROM patients WHERE id=$1', [ids.p1]).then(r => r.rowCount));
  assert.equal(never, 0);
});
