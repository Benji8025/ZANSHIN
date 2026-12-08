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
    expect(r.body).toEqual({ noShowFeePct: 150, depositPct: 50, paymentInstructions: 'Transferencia a CLABE 012345678901234567' });
    // Sin mandar los campos nuevos no se borran
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150 })).body.depositPct).toBe(50);
  });
});

describe('anticipo de la cita', () => {
  it('Recepción ve cuánto falta; los clínicos no ven montos', async () => {
    id.a1 = await appt(id.carla, 5);
    expect((await listed(rec, id.a1)).anticipo).toEqual({ pct: 50, requerido: 450, pagado: 0, paquete: false });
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
