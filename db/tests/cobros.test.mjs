// Fase 5a: cargos, paquetes, pagos y caja. Se ejecuta como `clinica_app`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers.mjs';

let t, ids = {};
const ctx = (user, roles) => ({ user, roles, clinic: ids.clinic });
const REC = () => ctx(ids.rec, 'RECEPCION');

before(async () => {
  t = await createTestDb('clinica_cobros_test');
  const { one, owner } = t;
  ids.clinic = await one(`INSERT INTO clinics(name) VALUES ('Clínica') RETURNING id`);
  const user = (e) => one(`INSERT INTO users(clinic_id,email,full_name) VALUES ($1,$2::text,$2::text) RETURNING id`, [ids.clinic, e]);
  ids.rec = await user('rec@x.mx');
  ids.psi = await user('psi@x.mx');
  ids.p1 = await one(`INSERT INTO patients(clinic_id,first_name,last_name) VALUES ($1,'Uno','X') RETURNING id`, [ids.clinic]);
  await owner.query(`INSERT INTO care_assignments(clinic_id,patient_id,professional_id,discipline) VALUES ($1,$2,$3,'PSICOLOGIA')`,
    [ids.clinic, ids.p1, ids.psi]);
  ids.svc = await one(`INSERT INTO service_types(clinic_id,name,discipline,duration_minutes,price_mxn)
                       VALUES ($1,'Sesión','PSICOLOGIA',60,800) RETURNING id`, [ids.clinic]);
  ids.free = await one(`INSERT INTO service_types(clinic_id,name,discipline,duration_minutes)
                        VALUES ($1,'Sin precio','PSICOLOGIA',60) RETURNING id`, [ids.clinic]);
});
after(() => t.drop());

let hour = 8;
const appt = (svc = ids.svc) => t.one(
  `INSERT INTO appointments(clinic_id,patient_id,professional_id,service_type_id,period,modality)
   VALUES ($1,$2,$3,$4,tstzrange($5::timestamptz, $5::timestamptz + interval '1 hour'),'EN_LINEA') RETURNING id`,
  [ids.clinic, ids.p1, ids.psi, svc, `2027-02-01 ${String(hour++).padStart(2, '0')}:00-06`]);
const setStatus = (id, s, who = ctx(ids.psi, 'PSICOLOGIA')) =>
  t.asApp(who, c => c.query(`UPDATE appointments SET status=$2 WHERE id=$1`, [id, s]));
const charges = (apptId) => t.owner.query(`SELECT * FROM charges WHERE appointment_id=$1 ORDER BY created_at`, [apptId]).then(r => r.rows);
const balance = () => t.owner.query(
  `SELECT (SELECT coalesce(sum(amount - discount),0) FROM charges WHERE patient_id=$1 AND cancelled_at IS NULL)
        - (SELECT coalesce(sum(amount),0) FROM payments WHERE patient_id=$1 AND voided_at IS NULL) AS b`, [ids.p1])
  .then(r => Number(r.rows[0].b));
const pay = (amount, method = 'TRANSFERENCIA', extra = {}) => t.asApp(REC(), c => c.query(
  `INSERT INTO payments(clinic_id,patient_id,folio,amount,method,cash_session_id,received_by)
   VALUES ($1,$2,next_folio('REC'),$3,$4,$5,$6) RETURNING id`,
  [ids.clinic, ids.p1, amount, method, extra.cash ?? null, ids.rec]).then(r => r.rows[0].id));

test('marcar «Asistió» genera el cargo de la sesión, aunque lo marque el clínico', async () => {
  ids.a1 = await appt();
  await setStatus(ids.a1, 'ASISTIO');
  const [c] = await charges(ids.a1);
  assert.equal(c.kind, 'SESION');
  assert.equal(Number(c.amount), 800);
  assert.equal(c.auto, true);
  assert.equal(c.created_by, ids.psi);
  assert.equal(await balance(), 800);
});

test('corregir a «No asistió» cancela el cargo; sin cuota de inasistencia no se cobra nada', async () => {
  await setStatus(ids.a1, 'NO_ASISTIO');
  const rows = await charges(ids.a1);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].cancelled_at);
  assert.match(rows[0].cancel_reason, /ASISTIO.*NO_ASISTIO/);
  assert.equal(await balance(), 0);
});

test('con cuota de inasistencia se cobra el porcentaje configurado', async () => {
  await t.owner.query(`UPDATE clinics SET no_show_fee_pct=50 WHERE id=$1`, [ids.clinic]);
  const a = await appt();
  await setStatus(a, 'NO_ASISTIO', REC());
  const [c] = await charges(a);
  assert.equal(c.kind, 'INASISTENCIA');
  assert.equal(Number(c.amount), 400);
  await setStatus(a, 'ASISTIO', REC());
  const rows = await charges(a);
  assert.equal(rows.filter(r => !r.cancelled_at).length, 1);
  assert.equal(rows.find(r => !r.cancelled_at).kind, 'SESION');
  await t.owner.query(`UPDATE clinics SET no_show_fee_pct=0 WHERE id=$1`, [ids.clinic]);
});

test('un servicio sin precio no genera cargo', async () => {
  const a = await appt(ids.free);
  await setStatus(a, 'ASISTIO');
  assert.equal((await charges(a)).length, 0);
});

test('los pagos se aplican solos al cargo más antiguo y el excedente queda como saldo a favor', async () => {
  const before = await balance();            // 800 de la sesión anterior
  assert.equal(before, 800);
  const p = await pay(1000);
  const alloc = await t.owner.query(`SELECT sum(amount) s FROM payment_allocations WHERE payment_id=$1`, [p]);
  assert.equal(Number(alloc.rows[0].s), 800);
  assert.equal(await balance(), -200);
  // la siguiente sesión consume el saldo a favor
  const a = await appt();
  await setStatus(a, 'ASISTIO');
  const [c] = await charges(a);
  const paid = await t.owner.query(`SELECT sum(amount) s FROM payment_allocations WHERE charge_id=$1`, [c.id]);
  assert.equal(Number(paid.rows[0].s), 200);
  ids.payment = p;
});

test('anular un pago libera lo que había cubierto', async () => {
  await t.asApp(REC(), c => c.query(`UPDATE payments SET voided_at=now(), voided_by=$2, void_reason='Error de captura' WHERE id=$1`,
    [ids.payment, ids.rec]));
  const n = await t.owner.query(`SELECT count(*) FROM payment_allocations WHERE payment_id=$1`, [ids.payment]);
  assert.equal(Number(n.rows[0].count), 0);
  await assert.rejects(t.asApp(REC(), c => c.query(`UPDATE payments SET amount=1 WHERE id=$1`, [ids.payment])), /no se modifica/);
  await assert.rejects(t.asApp(REC(), c => c.query(`DELETE FROM payments WHERE id=$1`, [ids.payment])), /permission denied|no se borra/);
});

test('un cargo solo admite descuento con motivo o cancelación', async () => {
  const id = await t.asApp(REC(), c => c.query(
    `INSERT INTO charges(clinic_id,patient_id,kind,description,service_date,amount,created_by)
     VALUES ($1,$2,'OTRO','Reposición de constancia',current_date,150,$3) RETURNING id`, [ids.clinic, ids.p1, ids.rec]).then(r => r.rows[0].id));
  await assert.rejects(t.asApp(REC(), c => c.query(`UPDATE charges SET amount=10 WHERE id=$1`, [id])), /solo admite/);
  await assert.rejects(t.asApp(REC(), c => c.query(`UPDATE charges SET discount=50 WHERE id=$1`, [id])), /check constraint/);
  await t.asApp(REC(), c => c.query(`UPDATE charges SET discount=50, discount_reason='Cortesía' WHERE id=$1`, [id]));
  await assert.rejects(t.asApp(REC(), c => c.query(`UPDATE charges SET discount=10 WHERE id=$1`, [id])), /no se puede reducir/);
  // Recepción no puede fabricar cargos «automáticos»
  await assert.rejects(t.asApp(REC(), c => c.query(
    `INSERT INTO charges(clinic_id,patient_id,kind,description,service_date,amount,auto,created_by)
     VALUES ($1,$2,'OTRO','Falso',current_date,1,true,$3)`, [ids.clinic, ids.p1, ids.rec])), /row-level security/);
});

test('un paquete cubre las sesiones hasta agotarse', async () => {
  const pkg = await t.asApp(REC(), async c => {
    const k = (await c.query(`INSERT INTO patient_packages(clinic_id,patient_id,name,discipline,service_type_id,sessions_total,price,created_by)
      VALUES ($1,$2,'Paquete 2 sesiones','PSICOLOGIA',$3,2,1400,$4) RETURNING id`, [ids.clinic, ids.p1, ids.svc, ids.rec])).rows[0].id;
    await c.query(`INSERT INTO charges(clinic_id,patient_id,kind,description,service_date,package_id,amount,created_by)
      VALUES ($1,$2,'PAQUETE','Paquete 2 sesiones',current_date,$3,1400,$4)`, [ids.clinic, ids.p1, k, ids.rec]);
    return k;
  });
  const covered = [];
  for (let i = 0; i < 3; i++) {
    const a = await appt();
    await setStatus(a, 'ASISTIO');
    covered.push((await charges(a))[0]);
  }
  assert.equal(covered[0].covered_by_package_id, pkg);
  assert.equal(Number(covered[0].discount), 800);
  assert.equal(covered[1].covered_by_package_id, pkg);
  assert.equal(covered[2].covered_by_package_id, null);
  assert.equal(Number(covered[2].discount), 0);
});

test('el efectivo exige caja abierta; una sola caja abierta; la caja cerrada no cambia', async () => {
  await assert.rejects(pay(100, 'EFECTIVO'), /check constraint/);
  const open = () => t.asApp(REC(), c => c.query(
    `INSERT INTO cash_sessions(clinic_id,opened_by,opening_amount) VALUES ($1,$2,500) RETURNING id`, [ids.clinic, ids.rec]).then(r => r.rows[0].id));
  const s = await open();
  await assert.rejects(open(), /cash_sessions_one_open/);
  await pay(300, 'EFECTIVO', { cash: s });
  await t.asApp(REC(), c => c.query(
    `UPDATE cash_sessions SET closed_at=now(), closed_by=$2, expected_amount=800, counted_amount=790 WHERE id=$1`, [s, ids.rec]));
  await assert.rejects(pay(100, 'EFECTIVO', { cash: s }), /abrir la caja/);
  await assert.rejects(t.asApp(REC(), c => c.query(`UPDATE cash_sessions SET counted_amount=800 WHERE id=$1`, [s])), /cerrada no cambia/);
});

test('los clínicos no ven cuentas ni pueden cobrar', async () => {
  const psi = ctx(ids.psi, 'PSICOLOGIA');
  for (const tbl of ['charges', 'payments', 'payment_allocations', 'cash_sessions', 'patient_packages']) {
    const n = await t.asApp(psi, c => c.query(`SELECT count(*) FROM ${tbl}`).then(r => Number(r.rows[0].count)));
    assert.equal(n, 0, tbl);
  }
  await assert.rejects(t.asApp(psi, c => c.query(
    `INSERT INTO payments(clinic_id,patient_id,folio,amount,method,received_by) VALUES ($1,$2,'X',1,'TRANSFERENCIA',$3)`,
    [ids.clinic, ids.p1, ids.psi])), /row-level security/);
});
