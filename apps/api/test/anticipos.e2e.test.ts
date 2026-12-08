// Anticipo al confirmar: se pide al paciente al menos el 50 % de la sesión (configurable), ligado a la cita.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';
import { MessagingService } from '../src/messaging/messaging.service';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, anon: Client;
let outbox: MessagingService['outbox'];
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const appt = (patient: string, inHours: number, svc = id.svc) => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
   SELECT p.clinic_id, $1, $2, $3, tstzrange(date_trunc('minute', now()) + make_interval(hours => $4::int),
                                           date_trunc('minute', now()) + make_interval(hours => $4::int) + interval '50 minutes'), 'EN_LINEA'
     FROM patients p WHERE p.id = $1 RETURNING id`, [patient, id.ana, svc, inHours]).then((r) => r.rows[0].id as string));
const listed = async (c: Client, apptId: string) => {
  const from = new Date().toISOString(), to = new Date(Date.now() + 3 * 86400_000).toISOString();
  const r = await c.req('GET', `/appointments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.find((a: any) => a.id === apptId);
};

beforeAll(async () => {
  t = await startTestApp('clinica_anticipos_e2e');
  outbox = t.app.get(MessagingService).outbox;
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  anon = new Client(t.app);
  const mk = async (b: Record<string, unknown>) => (await rec.req('POST', '/patients', { sex: 'F', birthDate: '1990-03-15', assignTo: [id.ana], ...b })).body.id as string;
  id.carla = await mk({ firstName: 'Carla', lastName: 'Ruiz', phone: '55 1234 5678' });
  id.diego = await mk({ firstName: 'Diego', lastName: 'Paz', phone: '55 2222 3333' });
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 50, priceMxn: 900 })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('configuración', () => {
  it('50 % por omisión; Dirección cambia el porcentaje y los datos de pago', async () => {
    expect((await t.director.req('GET', '/billing/settings')).body).toMatchObject({ depositPct: 50, paymentInstructions: '' });
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150, depositPct: 120 })).status).toBe(400);
    expect((await rec.req('PUT', '/billing/settings', { noShowFeePct: 150, depositPct: 50 })).status).toBe(403);
    const r = await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150, depositPct: 50, paymentInstructions: 'Transferencia a CLABE 012345678901234567' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ noShowFeePct: 150, depositPct: 50, cancelNoticeHours: 24, paymentInstructions: 'Transferencia a CLABE 012345678901234567' });
    // Sin mandar los campos nuevos no se borran
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150 })).body.depositPct).toBe(50);
  });
});

describe('anticipo de la cita', () => {
  it('Recepción ve cuánto falta; los clínicos no ven montos', async () => {
    id.a1 = await appt(id.carla, 5);
    expect((await listed(rec, id.a1)).anticipo).toEqual({ pct: 50, requerido: 450, pagado: 0, paquete: false, aviso_horas: 24 });
    expect((await listed(ana, id.a1)).anticipo).toBeNull();
    const p = await rec.req('GET', '/billing/deposits-pending?days=3');
    expect(p.status).toBe(200);
    expect(p.body).toEqual([expect.objectContaining({ appointment_id: id.a1, paciente: 'Carla Ruiz', required: 450, paid: 0, missing: 450 })]);
    expect((await ana.req('GET', '/billing/deposits-pending')).status).toBe(403);
    // ni llamando la función directo
    const leaked = await owner(async (c) => {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE clinica_app`);
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', (SELECT clinic_id::text FROM users WHERE id = $1::uuid), true),
                            set_config('app.roles', 'PSICOLOGIA', true)`, [id.ana]);
      const n = (await c.query(`SELECT count(*)::int AS n FROM appointment_deposit($1)`, [id.a1])).rows[0].n;
      await c.query('ROLLBACK');
      return n;
    });
    expect(leaked).toBe(0);
  });

  it('el pago se liga a la cita y se descuenta del anticipo', async () => {
    const pay = (b: Record<string, unknown>, patient = id.carla) => rec.req('POST', `/patients/${patient}/payments`, { method: 'TRANSFERENCIA', ...b });
    expect((await pay({ amount: 300, appointmentId: id.a1 }, id.diego)).status).toBe(400);   // la cita no es de Diego
    expect((await pay({ amount: 300, appointmentId: id.a1, reference: 'SPEI 123' })).status).toBe(201);
    expect((await listed(rec, id.a1)).anticipo).toMatchObject({ requerido: 450, pagado: 300 });
    expect((await rec.req('GET', '/billing/deposits-pending')).body[0]).toMatchObject({ missing: 150 });
    expect((await pay({ amount: 150, appointmentId: id.a1, method: 'TARJETA_DEBITO' })).status).toBe(201);
    expect((await rec.req('GET', '/billing/deposits-pending')).body).toEqual([]);
    const acct = (await rec.req('GET', `/patients/${id.carla}/account`)).body;
    expect(acct.balance).toBe(-450);   // queda como saldo a favor hasta que se cargue la sesión
    // Una cita cancelada ya no recibe anticipos
    id.a2 = await appt(id.carla, 30);
    expect((await rec.req('POST', `/appointments/${id.a2}/status`, { status: 'CANCELO', reason: 'Cambio de planes' })).status).toBe(201);
    expect((await pay({ amount: 100, appointmentId: id.a2 })).status).toBe(409);
  });

  it('si un paquete cubre la sesión no se pide anticipo', async () => {
    expect((await rec.req('POST', `/patients/${id.diego}/packages`, { name: 'Paquete 4', discipline: 'PSICOLOGIA', sessionsTotal: 4, price: 3200 })).status).toBe(201);
    id.a3 = await appt(id.diego, 6);
    expect((await listed(rec, id.a3)).anticipo).toMatchObject({ requerido: 0, paquete: true });
    expect((await rec.req('GET', '/billing/deposits-pending')).body).toEqual([]);
  });

  it('la página pública del recordatorio pide el anticipo y da los datos de pago', async () => {
    id.e1 = await rec.req('POST', '/patients', { sex: 'M', birthDate: '1988-01-01', assignTo: [id.ana], firstName: 'Eva', lastName: 'Sol', phone: '55 4444 5555' })
      .then((r) => r.body.id);
    id.a4 = await appt(id.e1, 4);
    expect((await t.director.req('PUT', '/reminders/settings', { enabled: true, hoursBefore: 24 })).status).toBe(200);
    expect((await t.director.req('POST', '/reminders/run')).status).toBe(200);
    const token = outbox.find((m) => m.to === '525544445555')!.linkSuffix;
    const v = await anon.req('GET', `/public/reminders/${token}`);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.deposit).toEqual({ pct: 50, amount: 450, total: 450, paid: 0, instructions: 'Transferencia a CLABE 012345678901234567' });
    // Al pagar, la página deja de pedirlo
    expect((await rec.req('POST', `/patients/${id.e1}/payments`, { amount: 450, method: 'TRANSFERENCIA', appointmentId: id.a4 })).status).toBe(201);
    expect((await anon.req('GET', `/public/reminders/${token}`)).body.deposit).toBeNull();
  });
});

describe('si la cita no se realiza', () => {
  const pay = (patient: string, appointmentId: string, amount = 450) =>
    rec.req('POST', `/patients/${patient}/payments`, { amount, method: 'TRANSFERENCIA', appointmentId });
  const deposit = (apptId: string) => owner((c) => c.query(
    `SELECT coalesce(sum(amount), 0)::float AS paid FROM payments WHERE appointment_id = $1 AND voided_at IS NULL`, [apptId]).then((r) => r.rows[0].paid as number));
  const balance = async (patient: string) => (await rec.req('GET', `/patients/${patient}/account`)).body;
  const cancel = (c: Client, apptId: string, extra: Record<string, unknown> = {}) =>
    c.req('POST', `/appointments/${apptId}/status`, { status: 'CANCELO', reason: 'El paciente avisó', ...extra });
  const mk = (firstName: string, phone: string) => rec.req('POST', '/patients', { sex: 'F', birthDate: '1991-01-01', assignTo: [id.ana], firstName, lastName: 'Prueba', phone })
    .then((r) => r.body.id as string);

  it('aviso mínimo configurable (24 h por omisión)', async () => {
    expect((await t.director.req('GET', '/billing/settings')).body.cancelNoticeHours).toBe(24);
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150, cancelNoticeHours: 200 })).status).toBe(400);
    expect((await listed(rec, id.a1)).anticipo.aviso_horas).toBe(24);
  });

  it('cancela con tiempo: el anticipo se abona a la siguiente cita', async () => {
    id.fer = await mk('Fer', '55 6666 0001');
    const first = await appt(id.fer, 48), second = await appt(id.fer, 72);
    expect((await pay(id.fer, first)).status).toBe(201);
    expect((await cancel(rec, first)).status).toBe(201);
    expect(await deposit(first)).toBe(0);
    expect(await deposit(second)).toBe(450);
    const acct = await balance(id.fer);
    expect(acct.balance).toBe(-450);
    expect(acct.charges).toHaveLength(0);
  });

  it('si aún no tiene otra cita, el anticipo espera a la que se agende', async () => {
    id.gil = await mk('Gil', '55 6666 0002');
    const only = await appt(id.gil, 50);
    expect((await pay(id.gil, only)).status).toBe(201);
    expect((await cancel(rec, only)).status).toBe(201);
    expect(await deposit(only)).toBe(450);   // en espera
    const next = await appt(id.gil, 170);
    expect(await deposit(only)).toBe(0);
    expect(await deposit(next)).toBe(450);
    expect((await listed(rec, next)) ?? { anticipo: 'fuera del rango' }).toBeTruthy();
  });

  it('cancela tarde: el anticipo se retiene como multa, salvo que Recepción lo perdone', async () => {
    id.hugo = await mk('Hugo', '55 6666 0003');
    const late = await appt(id.hugo, 3);
    expect((await pay(id.hugo, late)).status).toBe(201);
    expect((await cancel(ana, late, { keepDeposit: true })).status).toBe(403);   // el clínico no decide sobre dinero
    expect((await cancel(rec, late)).status).toBe(201);
    const acct = await balance(id.hugo);
    expect(acct.balance).toBe(0);
    expect(acct.charges).toEqual([expect.objectContaining({ kind: 'OTRO', amount: 450, pending: 0,
      description: 'Cancelación con menos de 24 h: se retiene el anticipo como multa' })]);
    // Recepción la perdona (canceló la clínica): no hay cargo y el anticipo espera la siguiente cita
    const late2 = await appt(id.hugo, 2);
    expect((await pay(id.hugo, late2)).status).toBe(201);
    expect((await cancel(rec, late2, { reason: 'La psicóloga se enfermó', keepDeposit: true })).status).toBe(201);
    expect((await balance(id.hugo)).balance).toBe(-450);
    const next = await appt(id.hugo, 100);
    expect(await deposit(next)).toBe(450);
  });

  it('si solo falta, el anticipo se aplica al cargo de inasistencia', async () => {
    id.ivan = await mk('Iván', '55 6666 0004');
    const a = await appt(id.ivan, 1);
    expect((await pay(id.ivan, a)).status).toBe(201);
    expect((await rec.req('POST', `/appointments/${a}/status`, { status: 'NO_ASISTIO' })).status).toBe(201);
    const acct = await balance(id.ivan);
    expect(acct.charges).toEqual([expect.objectContaining({ kind: 'INASISTENCIA', amount: 1350, paid: 450, pending: 900 })]);
    expect(acct.balance).toBe(900);
    expect(await deposit(a)).toBe(450);   // no se mueve a otra cita
    await appt(id.ivan, 80);
    expect(await deposit(a)).toBe(450);
  });

  it('la página pública explica qué pasa con el anticipo si cancela', async () => {
    const r = await anon.req('GET', `/public/reminders/${outbox.find((m) => m.to === '525544445555')!.linkSuffix}`);
    expect(r.body.depositPolicy).toEqual({ paid: 450, noticeHours: 24, late: true });
  });
});

