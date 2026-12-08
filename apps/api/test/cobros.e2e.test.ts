// Fase 5a: cobros, paquetes, pagos, recibos y caja.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client;
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
let day = 1;
/** Cita pasada (hace `day` días), creada directo en la base para no depender de horarios. */
const pastAppt = (svc = id.svc) => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
   SELECT clinic_id, $1, $2, $3, tstzrange(date_trunc('hour', now()) - make_interval(days => $4::int),
                                           date_trunc('hour', now()) - make_interval(days => $4::int) + interval '1 hour'), 'EN_LINEA'
     FROM patients WHERE id = $1 RETURNING id`, [id.p, id.ana, svc, day++]).then((r) => r.rows[0].id as string));
const account = async () => (await rec.req('GET', `/patients/${id.p}/account`)).body;

beforeAll(async () => {
  t = await startTestApp('clinica_cobros_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Rocío Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  const p = await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', sex: 'F', assignTo: [id.ana] });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  id.p = p.body.id;
  const s = await t.director.req('POST', '/service-types', { name: 'Psicoterapia individual', discipline: 'PSICOLOGIA', durationMinutes: 60, priceMxn: 800 });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  id.svc = s.body.id;
  id.free = (await t.director.req('POST', '/service-types', { name: 'Sesión sin precio', discipline: 'PSICOLOGIA', durationMinutes: 60 })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('cuenta del paciente', () => {
  it('marcar «Asistió» crea el cargo; los clínicos no ven la cuenta', async () => {
    id.a1 = await pastAppt();
    const st = await ana.req('POST', `/appointments/${id.a1}/status`, { status: 'ASISTIO' });
    expect(st.status, JSON.stringify(st.body)).toBe(201);
    const acc = await account();
    expect(acc.balance).toBe(800);
    expect(acc.charges[0]).toMatchObject({ kind: 'SESION', description: 'Psicoterapia individual', amount: 800, pending: 800,
      profesional: 'Psic. Ana López', auto: true });
    expect((await ana.req('GET', `/patients/${id.p}/account`)).status).toBe(403);
    expect((await ana.req('POST', `/patients/${id.p}/payments`, { amount: 100, method: 'TRANSFERENCIA' })).status).toBe(403);
  });

  it('una asistencia sin precio aparece como pendiente y se cobra a mano', async () => {
    const a = await pastAppt(id.free);
    await rec.req('POST', `/appointments/${a}/status`, { status: 'ASISTIO' });
    let pend = (await rec.req('GET', '/billing/pending')).body;
    expect(pend.unbilled.map((u: any) => u.appointment_id)).toContain(a);
    const c = await rec.req('POST', `/patients/${id.p}/charges`, { description: 'Sesión de valoración', amount: 600, appointmentId: a });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect((await rec.req('POST', `/patients/${id.p}/charges`, { description: 'Otra vez', amount: 600, appointmentId: a })).status).toBe(409);
    pend = (await rec.req('GET', '/billing/pending')).body;
    expect(pend.unbilled.map((u: any) => u.appointment_id)).not.toContain(a);
    expect(pend.debtors[0]).toMatchObject({ patient_id: id.p, balance: 1400 });
    id.manual = c.body.id;
  });

  it('descuento con motivo y cancelación de cargo', async () => {
    expect((await rec.req('POST', `/charges/${id.manual}/discount`, { amount: 700, reason: 'Beca parcial' })).status).toBe(400);
    expect((await rec.req('POST', `/charges/${id.manual}/discount`, { amount: 100, reason: 'x' })).status).toBe(400);
    expect((await rec.req('POST', `/charges/${id.manual}/discount`, { amount: 100, reason: 'Beca parcial' })).status).toBe(200);
    expect((await account()).balance).toBe(1300);
    expect((await rec.req('POST', `/charges/${id.manual}/cancel`, { reason: 'Se registró por error' })).status).toBe(200);
    expect((await rec.req('POST', `/charges/${id.manual}/cancel`, { reason: 'Se registró por error' })).status).toBe(409);
    expect((await account()).balance).toBe(800);
  });
});

describe('pagos y recibos', () => {
  it('el efectivo exige caja abierta; el pago se aplica y el excedente queda a favor', async () => {
    const noCash = await rec.req('POST', `/patients/${id.p}/payments`, { amount: 500, method: 'EFECTIVO' });
    expect(noCash.status).toBe(409);
    expect(noCash.body.message).toMatch(/abre la caja/);
    expect((await rec.req('POST', '/cash/open', { openingAmount: 500 })).status).toBe(201);
    expect((await rec.req('POST', '/cash/open', { openingAmount: 500 })).status).toBe(409);
    const p = await rec.req('POST', `/patients/${id.p}/payments`, { amount: 1000, method: 'EFECTIVO', payerName: 'Carla Ruiz' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(p.body.folio).toMatch(/^REC-\d{4}-00001$/);
    id.pay1 = p.body.id;
    const acc = await account();
    expect(acc.balance).toBe(-200);
    expect(acc.payments[0]).toMatchObject({ amount: 1000, applied: 800, method: 'EFECTIVO' });
    expect(acc.charges.find((c: any) => c.kind === 'SESION' && !c.cancelled_at).pending).toBe(0);
  });

  it('recibo en PDF con importe en letra', async () => {
    const r = await rec.raw('GET', `/payments/${id.pay1}/receipt.pdf`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await ana.raw('GET', `/payments/${id.pay1}/receipt.pdf`)).statusCode).toBe(403);
  });

  it('una transferencia con referencia; anularla libera lo aplicado', async () => {
    const a = await pastAppt();
    await ana.req('POST', `/appointments/${a}/status`, { status: 'ASISTIO' });
    expect((await account()).balance).toBe(600);
    const p = await rec.req('POST', `/patients/${id.p}/payments`, { amount: 600, method: 'TRANSFERENCIA', reference: 'SPEI 123456' });
    expect((await account()).balance).toBe(0);
    expect((await rec.req('POST', `/payments/${p.body.id}/void`, { reason: 'La transferencia fue rechazada' })).status).toBe(200);
    expect((await rec.req('POST', `/payments/${p.body.id}/void`, { reason: 'La transferencia fue rechazada' })).status).toBe(409);
    const acc = await account();
    expect(acc.balance).toBe(600);
    expect(acc.payments.find((x: any) => x.id === p.body.id)).toMatchObject({ applied: 0, void_reason: 'La transferencia fue rechazada' });
  });
});

describe('paquetes', () => {
  it('el paquete se cobra al venderse y cubre las siguientes sesiones', async () => {
    const k = await rec.req('POST', `/patients/${id.p}/packages`, { name: 'Paquete 4 sesiones', discipline: 'PSICOLOGIA', serviceTypeId: id.svc,
      sessionsTotal: 4, price: 2800 });
    expect(k.status, JSON.stringify(k.body)).toBe(201);
    id.pkg = k.body.id;
    expect((await account()).balance).toBe(3400);
    const a = await pastAppt();
    await ana.req('POST', `/appointments/${a}/status`, { status: 'ASISTIO' });
    const acc = await account();
    expect(acc.balance).toBe(3400);   // la sesión va cubierta: no suma
    expect(acc.packages[0]).toMatchObject({ used: 1, remaining: 3 });
    const covered = acc.charges.find((c: any) => c.appointment_id === a);
    expect(covered).toMatchObject({ covered_by_package_id: id.pkg, discount: 800, pending: 0 });
    // con sesiones usadas ya no se cancela
    expect((await rec.req('POST', `/packages/${id.pkg}/cancel`, { reason: 'El paciente se arrepintió' })).status).toBe(409);
  });

  it('un paquete sin usar se cancela junto con su cargo', async () => {
    const k = await rec.req('POST', `/patients/${id.p}/packages`, { name: 'Paquete psiquiatría', discipline: 'PSIQUIATRIA', sessionsTotal: 2, price: 2000 });
    expect((await account()).balance).toBe(5400);
    expect((await rec.req('POST', `/packages/${k.body.id}/cancel`, { reason: 'Se vendió por error' })).status).toBe(200);
    expect((await account()).balance).toBe(3400);
    expect((await rec.req('POST', `/patients/${id.p}/packages`, { name: 'Malo', discipline: 'PSIQUIATRIA', serviceTypeId: id.svc,
      sessionsTotal: 2, price: 10 })).status).toBe(400);
  });
});

describe('corte de caja', () => {
  it('el corte cuadra el efectivo; una diferencia exige explicación', async () => {
    const cur = (await rec.req('GET', '/cash/current')).body.open;
    expect(cur.expected_amount).toBe(1500);
    expect(cur.byMethod.find((m: any) => m.method === 'EFECTIVO')).toMatchObject({ count: 1, total: 1000 });
    const bad = await rec.req('POST', '/cash/close', { countedAmount: 1490 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/-10\.00/);
    const ok = await rec.req('POST', '/cash/close', { countedAmount: 1490, notes: 'Faltan $10 de cambio' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ expected: 1500, counted: 1490, difference: -10 });
    expect((await rec.req('GET', '/cash/current')).body.open).toBeNull();
    const hist = (await t.director.req('GET', '/cash/sessions')).body;
    expect(hist[0]).toMatchObject({ difference: -10, abrio: 'Rocío Recepción' });
    // el efectivo de una caja cerrada ya no se anula
    expect((await rec.req('POST', `/payments/${id.pay1}/void`, { reason: 'Error de captura' })).status).toBe(409);
  });

  it('cuota de inasistencia configurable por Dirección', async () => {
    expect((await rec.req('PUT', '/billing/settings', { noShowFeePct: 50 })).status).toBe(403);
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 50 })).status).toBe(200);
    const a = await pastAppt();
    await rec.req('POST', `/appointments/${a}/status`, { status: 'NO_ASISTIO' });
    const c = (await account()).charges.find((x: any) => x.appointment_id === a);
    expect(c).toMatchObject({ kind: 'INASISTENCIA', amount: 400 });
  });

  it('cambiar solo el precio de un servicio no altera sus otros campos', async () => {
    const s = await t.director.req('POST', '/service-types', { name: 'Primera vez', discipline: 'PSICOLOGIA', durationMinutes: 60, isFirstVisit: true, active: false });
    const r = await t.director.req('PATCH', `/service-types/${s.body.id}`, { priceMxn: 950 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ is_first_visit: true, active: false, price_mxn: '950.00' });
  });

  it('la bitácora registra cobros sin datos clínicos', async () => {
    const actions = await owner((c) => c.query(`SELECT DISTINCT action FROM audit.audit_log WHERE entity_type IN ('payment','charge','package','cash_session')`)
      .then((r) => r.rows.map((x) => x.action)));
    expect(actions).toEqual(expect.arrayContaining(['PAYMENT_RECEIVED', 'PAYMENT_VOIDED', 'CHARGE_CREATED', 'CHARGE_DISCOUNTED', 'PACKAGE_SOLD',
      'CASH_OPENED', 'CASH_CLOSED', 'RECEIPT_PRINTED']));
  });
});
