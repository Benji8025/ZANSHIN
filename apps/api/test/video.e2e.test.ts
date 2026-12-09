// Fase 5b: videollamada con Jitsi propio (JWT).
import pg from 'pg';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

const SECRET = 'secreto-de-prueba-para-jitsi-de-32-caracteres';
let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, luis: Client, anon: Client;
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
/** Cita que empieza dentro de `offsetMin` minutos. */
const appt = (offsetMin: number, modality = 'EN_LINEA') => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality, room_id)
   SELECT p.clinic_id, $1, $2, $3, tstzrange(now() + make_interval(mins => $4::int), now() + make_interval(mins => $4::int + 50)), $5::modality,
          CASE WHEN $5::modality = 'PRESENCIAL' THEN (SELECT id FROM rooms LIMIT 1) END
     FROM patients p WHERE p.id = $1 RETURNING id`, [id.p, id.ana, id.svc, offsetMin, modality]).then((r) => r.rows[0].id as string));
const decode = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

beforeAll(async () => {
  t = await startTestApp('clinica_video_e2e', { JITSI_DOMAIN: 'video.clinica.mx', JITSI_APP_ID: 'clinica', JITSI_APP_SECRET: SECRET });
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  ({ client: luis } = await t.createUser({ email: 'luis@c.mx', fullName: 'Luis Mora', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Luis Mora', professionalLicense: '5555555' } }));
  anon = new Client(t.app);
  id.p = (await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', sex: 'F', assignTo: [id.ana] })).body.id;
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Terapia en línea', discipline: 'PSICOLOGIA', durationMinutes: 50 })).body.id;
  await t.director.req('POST', '/rooms', { name: 'Consultorio 1' });
});
afterAll(async () => { await t?.stop(); });

describe('videollamada', () => {
  it('el profesional entra como moderador con un JWT firmado para su sala', async () => {
    id.a = await appt(10);
    const r = await ana.req('GET', `/appointments/${id.a}/video`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ domain: 'video.clinica.mx', displayName: 'Psic. Ana López' });
    expect(r.body.room).toMatch(/^zs-[a-z0-9]{20}$/);
    const [h, p, s] = r.body.jwt.split('.');
    expect(createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')).toBe(s);
    expect(decode(r.body.jwt)).toMatchObject({ aud: 'jitsi', iss: 'clinica', sub: 'video.clinica.mx', room: r.body.room, moderator: true,
      context: { user: { moderator: 'true' }, features: { recording: false } } });
    // la misma sala en cada ingreso
    expect((await ana.req('GET', `/appointments/${id.a}/video`)).body.room).toBe(r.body.room);
    id.room = r.body.room;
  });

  it('solo el profesional de la cita la abre; Recepción no', async () => {
    expect((await luis.req('GET', `/appointments/${id.a}/video`)).status).toBe(404);
    expect((await rec.req('GET', `/appointments/${id.a}/video`)).status).toBe(403);
  });

  it('respeta la ventana de tiempo y la modalidad', async () => {
    const later = await appt(24 * 60);
    const r = await ana.req('GET', `/appointments/${later}/video`);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/30 minutos antes/);
    const presencial = await appt(5 * 60, 'PRESENCIAL');
    expect((await ana.req('GET', `/appointments/${presencial}/video`)).body.message).toMatch(/presencial/);
  });

  it('Recepción genera el enlace del paciente; el paciente entra sin moderación', async () => {
    const l = await rec.req('POST', `/appointments/${id.a}/video/guest-link`);
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    expect(l.body.url).toMatch(/\/sala\/[A-Za-z0-9_-]{32}$/);
    const code = l.body.url.split('/').pop();
    const g = await anon.req('GET', `/public/video/${code}`);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect(g.body).toMatchObject({ state: 'ABIERTA', room: id.room, displayName: 'Carla', professional: 'Psic. Ana López' });
    expect(decode(g.body.jwt)).toMatchObject({ room: id.room, moderator: false });
    expect(JSON.stringify(g.body)).not.toMatch(/Ruiz/);   // solo el nombre de pila
    const stored = await owner((c) => c.query('SELECT video_guest_hash FROM appointments WHERE id = $1', [id.a]).then((r) => r.rows[0].video_guest_hash));
    expect(stored).not.toContain(code);
    // regenerar invalida el anterior
    const l2 = await ana.req('POST', `/appointments/${id.a}/video/guest-link`);
    expect((await anon.req('GET', `/public/video/${code}`)).status).toBe(404);
    expect((await anon.req('GET', `/public/video/${l2.body.url.split('/').pop()}`)).body.state).toBe('ABIERTA');
    expect((await luis.req('POST', `/appointments/${id.a}/video/guest-link`)).status).toBe(404);
    id.code = l2.body.url.split('/').pop();
  });

  it('antes de tiempo el paciente ve cuándo abre; si se cancela, no entra', async () => {
    const later = await appt(3 * 60);
    const code = (await rec.req('POST', `/appointments/${later}/video/guest-link`)).body.url.split('/').pop();
    const g = await anon.req('GET', `/public/video/${code}`);
    expect(g.body.state).toBe('TEMPRANO');
    expect(g.body.jwt).toBeUndefined();
    await rec.req('POST', `/appointments/${id.a}/status`, { status: 'CANCELO', reason: 'El paciente avisó' });
    const c = await anon.req('GET', `/public/video/${id.code}`);
    expect(c.body).toMatchObject({ state: 'CANCELADA' });
    expect(c.body.jwt).toBeUndefined();
  });

  it('la bitácora registra quién entró', async () => {
    const actions = await owner((c) => c.query(`SELECT action, actor_user_id FROM audit.audit_log WHERE action LIKE 'VIDEO_%'`).then((r) => r.rows));
    expect(actions.map((x) => x.action)).toEqual(expect.arrayContaining(['VIDEO_HOST_JOINED', 'VIDEO_LINK_CREATED', 'VIDEO_GUEST_JOINED']));
    expect(actions.find((x) => x.action === 'VIDEO_GUEST_JOINED').actor_user_id).toBeNull();
  });
});

describe('sin configuración', () => {
  it('responde 503 claro', async () => {
    const t2 = await startTestApp('clinica_video_off_e2e');
    try {
      const r = await t2.director.req('GET', '/public/video/abcdefghijabcdefghijabcdefghij12');
      expect(r.status).toBe(503);
      expect(r.body.message).toMatch(/no está configurada/);
    } finally { await t2.stop(); }
  });
});
