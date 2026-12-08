// Fase 5c: recordatorios automáticos (modo simulado: nada sale a internet).
import pg from 'pg';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';
import { MessagingService } from '../src/messaging/messaging.service';
import { AutoRemindersService } from '../src/reminders/auto-reminders.service';

const WA_SECRET = 'secreto-de-la-app-de-meta';
let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, anon: Client;
let outbox: MessagingService['outbox'];
let auto: AutoRemindersService;
const id: Record<string, string> = {};
const year = new Date().getFullYear();
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const appt = (patient: string, inHours: number, modality = 'EN_LINEA') => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality, room_id)
   SELECT p.clinic_id, $1, $2, $3, tstzrange(date_trunc('minute', now()) + make_interval(hours => $4::int),
                                           date_trunc('minute', now()) + make_interval(hours => $4::int) + interval '50 minutes'), $5::modality,
          CASE WHEN $5::modality = 'PRESENCIAL' THEN (SELECT id FROM rooms LIMIT 1) END
     FROM patients p WHERE p.id = $1 RETURNING id`, [patient, id.ana, id.svc, inHours, modality]).then((r) => r.rows[0].id as string));
const reminders = (apptId: string) => owner((c) => c.query(`SELECT * FROM reminders WHERE appointment_id = $1 ORDER BY recipient_name`, [apptId]).then((r) => r.rows));
const tokenOf = (text: string) => text.match(/\/confirmar\/([A-Za-z0-9_-]+)/)![1];
const signed = (body: unknown) => {
  const raw = JSON.stringify(body);
  return [raw, { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', WA_SECRET).update(raw).digest('hex')}` }] as const;
};

beforeAll(async () => {
  t = await startTestApp('clinica_recordatorios_e2e', { WHATSAPP_APP_SECRET: WA_SECRET, WHATSAPP_VERIFY_TOKEN: 'verifica-123',
    JITSI_DOMAIN: 'video.clinica.mx', JITSI_APP_ID: 'clinica', JITSI_APP_SECRET: 'secreto-de-prueba-para-jitsi-de-32-caracteres' });
  outbox = t.app.get(MessagingService).outbox;
  auto = t.app.get(AutoRemindersService);
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  anon = new Client(t.app);
  const mk = async (b: Record<string, unknown>) => {
    const r = await rec.req('POST', '/patients', { sex: 'F', assignTo: [id.ana], ...b });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  id.carla = await mk({ firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', phone: '55 1234 5678' });
  id.tomas = await mk({ firstName: 'Tomás', lastName: 'Mena', birthDate: `${year - 10}-01-01`, preferredChannel: 'EMAIL',
    guardians: [{ fullName: 'Laura Mena', relationship: 'Madre', email: 'laura@correo.mx' },
      { fullName: 'Pedro Mena', relationship: 'Padre', phone: '5587654321', receivesReminders: false }] });
  id.sin = await mk({ firstName: 'Sin', lastName: 'Contacto', birthDate: '1985-01-01' });
  id.falla = await mk({ firstName: 'Fallo', lastName: 'Correo', birthDate: '1985-01-01', email: 'falla@correo.mx', preferredChannel: 'EMAIL' });
  id.manual = await mk({ firstName: 'Manual', lastName: 'Previo', birthDate: '1985-01-01', phone: '5511112222' });
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 50 })).body.id;
  await t.director.req('POST', '/rooms', { name: 'Consultorio 1' });
});
afterAll(async () => { await t?.stop(); });

describe('configuración', () => {
  it('Dirección activa los recordatorios; Recepción solo los ve', async () => {
    expect((await rec.req('GET', '/reminders/settings')).body).toMatchObject({ enabled: false, hoursBefore: 24, mode: 'simulado' });
    expect((await rec.req('PUT', '/reminders/settings', { enabled: true, hoursBefore: 24 })).status).toBe(403);
    const r = await t.director.req('PUT', '/reminders/settings', { enabled: true, hoursBefore: 24 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.enabled).toBe(true);
  });
});

describe('envío', () => {
  it('encola y envía por el canal preferido; a un menor solo le escriben sus tutores', async () => {
    id.a1 = await appt(id.carla, 3);
    id.a2 = await appt(id.tomas, 5, 'PRESENCIAL');
    id.far = await appt(id.carla, 30);
    id.a3 = await appt(id.sin, 6);
    id.a4 = await appt(id.falla, 7);
    id.a5 = await appt(id.manual, 8);
    expect((await rec.req('POST', `/appointments/${id.a5}/reminders`, { channel: 'WHATSAPP' })).status).toBe(201);

    const r = await t.director.req('POST', '/reminders/run');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ queued: 4, sent: 2 });

    const [c] = await reminders(id.a1);
    expect(c).toMatchObject({ channel: 'WHATSAPP', recipient_contact: '525512345678', status: 'ENVIADO', is_manual: false, attempts: 1 });
    expect(c.provider_message_id).toMatch(/^sim-/);
    const wa = outbox.find((m) => m.to === '525512345678')!;
    expect(wa.params).toEqual(['Carla Ruiz', 'Carla Ruiz', 'Psic. Ana López', expect.any(String), expect.any(String), 'en línea', 'Clínica Prueba']);
    expect(wa.text).toMatch(/\/confirmar\/[A-Za-z0-9_-]{32}/);
    expect(wa.text).toMatch(/consulta en línea/);
    // El código no queda en claro en la base: el mensaje guarda un marcador.
    expect(c.message).toContain('{{enlace_confirmacion}}');
    expect(c.message).not.toContain(wa.linkSuffix);
    id.carlaToken = wa.linkSuffix;
    id.carlaMsg = c.provider_message_id;

    const tomas = await reminders(id.a2);
    expect(tomas).toHaveLength(1);
    expect(tomas[0]).toMatchObject({ recipient_kind: 'TUTOR', recipient_name: 'Laura Mena', channel: 'EMAIL', status: 'ENVIADO' });
    expect(outbox.find((m) => m.to === 'laura@correo.mx')!.subject).toMatch(/Recordatorio de cita/);

    expect(await reminders(id.far)).toHaveLength(0);                 // fuera de la ventana
    expect((await reminders(id.a5)).every((x) => x.is_manual)).toBe(true);   // ya tenía uno manual
    const [sin] = await reminders(id.a3);
    expect(sin).toMatchObject({ status: 'FALLIDO', last_error: expect.stringMatching(/Sin celular/) });
    expect((await rec.req('GET', '/notifications')).body.some((n: any) => n.kind === 'REMINDER_FAILED')).toBe(true);
    // una segunda vuelta no duplica
    expect((await t.director.req('POST', '/reminders/run')).body.queued).toBe(0);
  });

  it('reintenta con espera creciente y a la tercera queda fallido', async () => {
    let [f] = await reminders(id.a4);
    expect(f).toMatchObject({ status: 'PENDIENTE', attempts: 1, last_error: 'Fallo simulado del proveedor' });
    await auto.tick(new Date(Date.now() + 11 * 60_000));
    [f] = await reminders(id.a4);
    expect(f).toMatchObject({ status: 'PENDIENTE', attempts: 2 });
    await auto.tick(new Date(Date.now() + 32 * 60_000));
    [f] = await reminders(id.a4);
    expect(f).toMatchObject({ status: 'FALLIDO', attempts: 3 });
  });
});

describe('respuesta del paciente', () => {
  it('confirma desde el enlace; la cita queda confirmada por «Sistema»', async () => {
    const v = await anon.req('GET', `/public/reminders/${id.carlaToken}`);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body).toMatchObject({ professional: 'Psic. Ana López', canConfirm: true, canCancel: true, video: true, modality: 'EN_LINEA' });
    expect(JSON.stringify(v.body)).not.toMatch(/Ruiz/);
    const c = await anon.req('POST', `/public/reminders/${id.carlaToken}`, { answer: 'CONFIRMAR' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ appointmentStatus: 'CONFIRMADA', response: 'CONFIRMADO', canConfirm: false });
    const h = await owner((x) => x.query(
      `SELECT u.full_name FROM appointment_status_history h JOIN users u ON u.id = h.changed_by WHERE h.appointment_id = $1 AND h.to_status = 'CONFIRMADA'`,
      [id.a1]).then((r) => r.rows[0]));
    expect(h.full_name).toBe('Sistema (automático)');
    expect((await anon.req('GET', '/public/reminders/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);
  });

  it('el mismo enlace sirve para entrar a la consulta en línea', async () => {
    const g = await anon.req('GET', `/public/video/${id.carlaToken}`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body.state).toBe('TEMPRANO');
  });

  it('webhook de WhatsApp: verificación, firma, botón «No podré asistir» y estados', async () => {
    expect((await anon.req('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-123&hub.challenge=777')).body).toBe(777);
    expect((await anon.req('GET', '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=777')).status).toBe(403);
    const body = { entry: [{ changes: [{ value: {
      statuses: [{ id: id.carlaMsg, status: 'read' }],
      messages: [{ type: 'button', context: { id: id.carlaMsg }, button: { payload: 'CANCELAR', text: 'No podré asistir' } }],
    } }] }] };
    expect((await anon.req('POST', '/webhooks/whatsapp', JSON.stringify(body), { 'content-type': 'application/json',
      'x-hub-signature-256': 'sha256=00' })).status).toBe(403);
    const [raw, headers] = signed(body);
    const r = await anon.req('POST', '/webhooks/whatsapp', raw, headers);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const st = await owner((x) => x.query('SELECT status, cancel_reason FROM appointments WHERE id = $1', [id.a1]).then((q) => q.rows[0]));
    expect(st).toMatchObject({ status: 'CANCELO', cancel_reason: expect.stringMatching(/recordatorio/) });
    const [rem] = await reminders(id.a1);
    expect(rem).toMatchObject({ status: 'CANCELADO_POR_PACIENTE', response_note: 'Respondió con el botón de WhatsApp' });
    expect(rem.read_at).not.toBeNull();
    expect((await ana.req('GET', '/notifications')).body.some((n: any) => n.kind === 'APPOINTMENT_CANCELLED')).toBe(true);
    // una cita cancelada ya no se confirma
    expect((await anon.req('POST', `/public/reminders/${id.carlaToken}`, { answer: 'CONFIRMAR' })).status).toBe(409);
  });

  it('el usuario «Sistema» no aparece ni se puede editar', async () => {
    const users = (await t.director.req('GET', '/users')).body;
    expect(users.some((u: any) => /Sistema/.test(u.full_name))).toBe(false);
    const sys = await owner((x) => x.query('SELECT id FROM users WHERE is_system').then((q) => q.rows[0].id));
    expect((await t.director.req('GET', `/users/${sys}`)).status).toBe(404);
    expect(await owner((x) => x.query('SELECT 1 FROM auth.credentials WHERE user_id = $1', [sys]).then((q) => q.rowCount))).toBe(0);
  });
});
