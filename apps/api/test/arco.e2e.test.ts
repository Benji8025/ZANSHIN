// Fase 6a: derechos ARCO (acceso, rectificación, cancelación y oposición).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';
import { addBusinessDays, businessDaysUntil, mxHolidays } from '../src/common/business-days';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client;
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const appt = (patient: string, inHours: number, status = 'PROGRAMADA') => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality, status)
   SELECT p.clinic_id, $1, $2, $3, tstzrange(date_trunc('minute', now()) + make_interval(hours => $4::int),
                                           date_trunc('minute', now()) + make_interval(hours => $4::int) + interval '50 minutes'), 'EN_LINEA', $5::appointment_status
     FROM patients p WHERE p.id = $1 RETURNING id`, [patient, id.ana, id.svc, inHours, status]).then((r) => r.rows[0].id as string));
const request = (patientId: string, right: string, extra: Record<string, unknown> = {}) => rec.req('POST', '/arco', {
  patientId, right, requesterName: 'Carla Ruiz', requesterRelation: 'TITULAR', identityDocument: 'INE revisada en recepción',
  channel: 'PRESENCIAL', contact: 'carla@correo.mx', description: 'Solicita ejercer su derecho', ...extra });

beforeAll(async () => {
  t = await startTestApp('clinica_arco_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  const mk = async (firstName: string, phone: string) => (await rec.req('POST', '/patients', { sex: 'F', birthDate: '1990-03-15', assignTo: [id.ana],
    firstName, lastName: 'Ruiz', phone, curp: firstName === 'Carla' ? 'RUCC900315MDFZRR09' : undefined })).body.id as string;
  id.carla = await mk('Carla', '55 1111 0001');
  id.olga = await mk('Olga', '55 1111 0002');
  id.cami = await mk('Camila', '55 1111 0003');
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 50, priceMxn: 900 })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('días hábiles', () => {
  it('sin fines de semana ni días de descanso obligatorio', () => {
    expect([...mxHolidays(2027)].sort()).toEqual(['2027-01-01', '2027-02-01', '2027-03-15', '2027-05-01', '2027-09-16', '2027-11-15', '2027-12-25']);
    expect(mxHolidays(2030).has('2030-10-01')).toBe(true);
    expect(addBusinessDays('2026-12-21', 5)).toBe('2026-12-29');   // 25 de diciembre no cuenta
    expect(addBusinessDays('2026-12-11', 20)).toBe('2027-01-12');   // 1 de enero tampoco
    expect(businessDaysUntil('2026-12-21', '2026-12-29')).toBe(5);
    expect(businessDaysUntil('2026-12-29', '2026-12-21')).toBe(-5);
  });
});

describe('solicitudes', () => {
  it('Recepción registra; plazo de respuesta de 20 días hábiles; los clínicos no ven nada', async () => {
    const r = await request(id.carla, 'ACCESO', { receivedOn: '2026-12-01' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ folio: expect.stringMatching(/^ARCO-\d{4}-00001$/), status: 'RECIBIDA', received_on: '2026-12-01',
      response_due: addBusinessDays('2026-12-01', 20), nextStep: 'RESPONDER', paciente: 'Carla Ruiz' });
    id.acceso = r.body.id;
    expect((await ana.req('GET', '/arco')).status).toBe(403);
    expect((await ana.req('POST', '/arco', {})).status).toBe(403);
    expect((await request(id.carla, 'ACCESO', { receivedOn: '2999-01-01' })).status).toBe(400);
    expect((await rec.req('GET', '/arco')).body.map((x: any) => x.id)).toEqual([id.acceso]);
    const n = await t.director.req('GET', '/notifications');
    expect(n.body.some((x: any) => x.kind === 'ARCO' && x.title.includes('Acceso'))).toBe(true);
  });

  it('solo Dirección responde, una vez; el informe de acceso sale en PDF', async () => {
    expect((await rec.req('POST', `/arco/${id.acceso}/respond`, { decision: 'PROCEDENTE', response: 'Procede el acceso a sus datos' })).status).toBe(403);
    expect((await t.director.req('POST', `/arco/${id.acceso}/access-report.pdf`)).status).toBe(404);
    expect((await t.director.raw('GET', `/arco/${id.acceso}/access-report.pdf`)).statusCode).toBe(409);   // aún sin respuesta
    const r = await t.director.req('POST', `/arco/${id.acceso}/respond`, { decision: 'PROCEDENTE', response: 'Procede el acceso a sus datos personales' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'RESPONDIDA', decision: 'PROCEDENTE', nextStep: 'HACER_EFECTIVA', execution_due: expect.any(String) });
    expect((await t.director.req('POST', `/arco/${id.acceso}/respond`, { decision: 'IMPROCEDENTE', response: 'Cambio de opinión total' })).status).toBe(409);
    const pdf = await t.director.raw('GET', `/arco/${id.acceso}/access-report.pdf`);
    expect(pdf.statusCode, pdf.body.slice(0, 300)).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    expect((await rec.raw('GET', `/arco/${id.acceso}/access-report.pdf`)).statusCode).toBe(403);
    const ex = await t.director.req('POST', `/arco/${id.acceso}/execute`, { note: 'Se entregó el informe en recepción', confirm: true });
    expect(ex.status, JSON.stringify(ex.body)).toBe(201);
    expect(ex.body).toMatchObject({ status: 'ATENDIDA', atendio: expect.any(String) });
    expect((await t.director.req('POST', `/arco/${id.acceso}/execute`, { note: 'Otra vez', confirm: true })).status).toBe(409);
    expect((await rec.req('GET', '/arco')).body).toEqual([]);
    expect((await rec.req('GET', '/arco?status=todas')).body).toHaveLength(1);
    // la solicitud no se altera ni se borra, ni en la base
    await expect(owner((c) => c.query(`UPDATE arco_requests SET description = 'otra cosa' WHERE id = $1`, [id.acceso]))).rejects.toThrow(/no se modifican/);
    await expect(owner((c) => c.query(`DELETE FROM arco_requests WHERE id = $1`, [id.acceso]))).rejects.toThrow(/no se borra/);
  });

  it('una solicitud improcedente no se hace efectiva', async () => {
    const r = await request(id.carla, 'RECTIFICACION', { description: 'Quiere cambiar su fecha de nacimiento sin documento' });
    expect((await t.director.req('POST', `/arco/${r.body.id}/respond`, { decision: 'IMPROCEDENTE', response: 'No acreditó el dato correcto con documento' })).status).toBe(201);
    expect((await t.director.req('POST', `/arco/${r.body.id}/execute`, { note: 'Se intentó atender', confirm: true })).status).toBe(409);
    expect((await rec.req('GET', '/arco')).body).toEqual([]);   // ya no está abierta
  });
});

describe('efectos', () => {
  it('oposición: el paciente deja de recibir recordatorios automáticos', async () => {
    const r = await request(id.olga, 'OPOSICION', { requesterName: 'Olga Ruiz', description: 'No quiere recibir mensajes por WhatsApp' });
    await t.director.req('POST', `/arco/${r.body.id}/respond`, { decision: 'PROCEDENTE', response: 'Procede: dejaremos de enviarle mensajes' });
    expect((await t.director.req('POST', `/arco/${r.body.id}/execute`, { note: 'Mensajes automáticos desactivados', confirm: true })).status).toBe(201);
    expect((await rec.req('GET', `/patients/${id.olga}`)).body.no_automatic_messages).toBe(true);
    await appt(id.olga, 3);
    await appt(id.carla, 4);
    await t.director.req('PUT', '/reminders/settings', { enabled: true, hoursBefore: 24 });
    expect((await t.director.req('POST', '/reminders/run')).body).toMatchObject({ queued: 1 });   // solo Carla
  });

  it('cancelación: el expediente se bloquea y se conserva 5 años desde el último acto', async () => {
    const past = await appt(id.cami, -24 * 30, 'ASISTIO');
    const next = await appt(id.cami, 48);
    const r = await request(id.cami, 'CANCELACION', { requesterName: 'Camila Ruiz', description: 'Pide que se eliminen sus datos' });
    await t.director.req('POST', `/arco/${r.body.id}/respond`, { decision: 'PROCEDENTE_PARCIAL',
      response: 'Se bloquean sus datos; el expediente clínico se conserva 5 años por la NOM-004 y después se suprime' });
    const ex = await t.director.req('POST', `/arco/${r.body.id}/execute`, { note: 'Expediente bloqueado', confirm: true });
    expect(ex.status, JSON.stringify(ex.body)).toBe(201);
    expect(ex.body, JSON.stringify(ex.body)).toMatchObject({ bloqueado: true, paciente: 'Camila Ruiz' });
    const [p] = await owner((c) => c.query(`SELECT blocked_at, retain_until::text,
        ((SELECT (lower(period) AT TIME ZONE 'America/Mexico_City')::date FROM appointments WHERE id = $2) + interval '5 years')::date::text AS expected
        FROM patients WHERE id = $1`, [id.cami, past]).then((x) => x.rows));
    expect(p.blocked_at).not.toBeNull();
    expect(p.retain_until).toBe(p.expected);
    expect((await owner((c) => c.query(`SELECT status FROM appointments WHERE id = $1`, [next]))).rows[0].status).toBe('CANCELO');
    // solo Dirección lo ve; nadie lo modifica ni le agenda
    expect((await rec.req('GET', `/patients/${id.cami}`)).status).toBe(404);
    expect((await ana.req('GET', `/patients/${id.cami}`)).status).toBe(404);
    expect((await t.director.req('GET', `/patients/${id.cami}`)).body.blocked_at).toBeTruthy();
    expect((await t.director.req('PATCH', `/patients/${id.cami}`, { phone: '5500000000' })).status).toBe(403);
    await expect(appt(id.cami, 72)).rejects.toThrow(/bloqueado/);
    // Recepción sigue viendo la solicitud, sin el nombre
    const list = (await rec.req('GET', '/arco?status=todas')).body;
    expect(list.find((x: any) => x.id === r.body.id)).toMatchObject({ paciente: 'Expediente bloqueado', status: 'ATENDIDA' });
  });

  it('plazo de conservación: solo Dirección ve la lista y se marca lo vencido', async () => {
    expect((await rec.req('GET', '/arco/retention')).status).toBe(403);
    expect((await ana.req('GET', '/arco/retention')).status).toBe(403);
    const list = (await t.director.req('GET', '/arco/retention')).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: id.cami, paciente: 'Camila Ruiz', vencido: false });
    expect(list[0].folio).toMatch(/^ARCO-/);
    expect(list[0].diasRestantes).toBeGreaterThan(365 * 4);
    // Al llegar la fecha queda marcado como vencido (la supresión espera el procedimiento legal).
    await owner((c) => c.query(`SET session_replication_role = replica;
      UPDATE patients SET retain_until = current_date - 1 WHERE id = '${id.cami}';
      SET session_replication_role = DEFAULT`));
    const [v] = (await t.director.req('GET', '/arco/retention')).body;
    expect(v).toMatchObject({ vencido: true });
    expect(v.diasRestantes).toBeLessThanOrEqual(0);
  });
});
