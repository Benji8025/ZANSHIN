// Fase 2: capa clínica compartida, notas firmadas y adendas, compartición con aprobación (D4).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, perez: Client, luis: Client;
const id: Record<string, string> = {};
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const content = { temas: 'Duelo por la pérdida de su padre', observaciones: 'Afecto triste, orientada', intervencion: 'Validación, psicoeducación',
  plan: 'Registro de pensamientos', riesgo: 'Niega ideación suicida' };

beforeAll(async () => {
  t = await startTestApp('clinica_capa_clinica_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López' } }));
  ({ id: id.perez, client: perez } = await t.createUser({ email: 'perez@c.mx', fullName: 'Juan Pérez', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dr. Juan Pérez' } }));
  ({ id: id.luis, client: luis } = await t.createUser({ email: 'luis@c.mx', fullName: 'Luis Gómez', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Luis Gómez' } }));
  const p = await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', assignTo: [id.ana, id.perez] });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  id.p = p.body.id;
  id.aAna = p.body.equipo_tratante.find((e: any) => e.profesionalId === id.ana).id;
});
afterAll(async () => { await t?.stop(); });

describe('capa clínica compartida', () => {
  it('Recepción no entra a nada clínico', async () => {
    expect((await rec.req('GET', `/patients/${id.p}/clinical`)).status).toBe(403);
    expect((await rec.req('GET', `/patients/${id.p}/notes`)).status).toBe(403);
    expect((await rec.req('GET', '/shares')).status).toBe(403);
  });

  it('el equipo comparte la ficha; ediciones simultáneas no se pisan', async () => {
    const data = { motivoConsulta: 'Tristeza persistente', alergias: 'Penicilina' };
    const r = await ana.req('PUT', `/patients/${id.p}/clinical`, { data, riskLevel: 'BAJO', version: 0 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const seen = (await perez.req('GET', `/patients/${id.p}/clinical`)).body;
    expect(seen).toMatchObject({ acceso: 'EDICION', riesgo: 'BAJO', version: 1, ficha: { motivoConsulta: 'Tristeza persistente', alergias: 'Penicilina' } });
    // Pérez edita con la versión que tenía Ana antes (0): conflicto
    expect((await perez.req('PUT', `/patients/${id.p}/clinical`, { data, riskLevel: 'ALTO', version: 0 })).status).toBe(409);
    expect((await perez.req('PUT', `/patients/${id.p}/clinical`, { data: { ...data, medicacionActual: 'Sertralina 50 mg' }, riskLevel: 'MODERADO', version: 1 })).status).toBe(200);
    expect((await t.director.req('GET', `/patients/${id.p}/clinical`)).body.riesgo).toBe('MODERADO');
    // Un psicólogo ajeno ni siquiera sabe que existe
    expect((await luis.req('GET', `/patients/${id.p}/clinical`)).status).toBe(404);
    // Cifrada en la base
    const raw = await owner((c) => c.query('SELECT data_enc FROM clinical_summaries').then((x) => x.rows[0].data_enc as string));
    expect(raw.startsWith('v1:')).toBe(true);
    expect(raw).not.toContain('Penicilina');
  });

  it('diagnósticos CIE con uno principal', async () => {
    const a = await perez.req('POST', `/patients/${id.p}/diagnoses`, { code: 'f32.1', description: 'Episodio depresivo moderado', isPrimary: true });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const b = await ana.req('POST', `/patients/${id.p}/diagnoses`, { code: 'Z63.4', description: 'Duelo', isPrimary: true });
    expect(b.status).toBe(201);
    let dx = (await perez.req('GET', `/patients/${id.p}/clinical`)).body.diagnosticos;
    expect(dx.filter((d: any) => d.is_primary).map((d: any) => d.code)).toEqual(['Z63.4']);
    expect(dx.find((d: any) => d.code === 'F32.1')).toBeTruthy();
    expect((await ana.req('PATCH', `/diagnoses/${b.body.id}`, { status: 'RESUELTO' })).status).toBe(200);
    dx = (await ana.req('GET', `/patients/${id.p}/clinical`)).body.diagnosticos;
    expect(dx.at(-1)).toMatchObject({ code: 'Z63.4', status: 'RESUELTO', resolved_on: today() });
    expect((await ana.req('POST', `/patients/${id.p}/diagnoses`, { code: 'no válido', description: 'x' })).status).toBe(400);
  });
});

describe('notas detalladas', () => {
  it('el borrador es solo del autor; se edita y se firma', async () => {
    const r = await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), kind: 'PRIMERA_VEZ', content: { ...content, plan: '' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    id.n1 = r.body.id;
    expect((await perez.req('GET', `/notes/${id.n1}`)).status).toBe(404);
    expect((await t.director.req('GET', `/notes/${id.n1}`)).status).toBe(404);   // Dirección no ve borradores
    expect((await ana.req('PATCH', `/notes/${id.n1}`, { content })).status).toBe(200);
    const s = await ana.req('POST', `/notes/${id.n1}/sign`);
    expect(s.status).toBe(201);
    expect(s.body.huella).toMatch(/^[0-9a-f]{64}$/);
    const n = (await ana.req('GET', `/notes/${id.n1}`)).body;
    expect(n).toMatchObject({ status: 'FIRMADA', integra: true, editable: false, fechaSesion: today(), acceso: 'AUTOR', contenido: content });
    const raw = await owner((c) => c.query('SELECT content_enc FROM clinical_notes WHERE id=$1', [id.n1]).then((x) => x.rows[0].content_enc as string));
    expect(raw).not.toContain('Duelo');
  });

  it('D1: firmada no se edita ni se borra; se corrige con adendas del autor', async () => {
    expect((await ana.req('PATCH', `/notes/${id.n1}`, { content })).status).toBe(403);
    expect((await ana.req('DELETE', `/notes/${id.n1}`)).status).toBe(403);
    expect((await perez.req('POST', `/notes/${id.n1}/addenda`, { text: 'Intento de corrección ajena' })).status).toBe(404);
    expect((await ana.req('POST', `/notes/${id.n1}/addenda`, { text: 'Corrección: la pérdida fue hace 3 meses, no 6.' })).status).toBe(201);
    const n = (await ana.req('GET', `/notes/${id.n1}`)).body;
    expect(n.adendas).toHaveLength(1);
    expect(n.adendas[0]).toMatchObject({ autor: 'Psic. Ana López', integra: true, texto: expect.stringMatching(/3 meses/) });
  });

  it('Dirección lee las notas firmadas y queda en la bitácora', async () => {
    const n = await t.director.req('GET', `/notes/${id.n1}`);
    expect(n.status).toBe(200);
    expect(n.body.acceso).toBe('DIRECCION');
    const log = (await t.director.req('GET', '/audit?action=VIEW')).body;
    const items = log.items ?? log;
    expect(items.some((e: any) => e.entity_type === 'clinical_note' && e.access_basis === 'DIRECCION')).toBe(true);
  });

  it('el resto del equipo no ve notas detalladas ajenas (ni en la lista)', async () => {
    expect((await perez.req('GET', `/notes/${id.n1}`)).status).toBe(404);
    const list = (await perez.req('GET', `/patients/${id.p}/notes`)).body;
    expect(list.notas).toEqual([]);
    expect(list.puedeEscribir).toBe(true);
  });

  it('una alteración en la base rompe la huella de la firma', async () => {
    const tmp = (await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), content })).body.id;
    await ana.req('POST', `/notes/${tmp}/sign`);
    await owner(async (c) => {
      await c.query('ALTER TABLE clinical_notes DISABLE TRIGGER clinical_notes_immutable');
      await c.query(`UPDATE clinical_notes SET session_date = session_date - 1 WHERE id = $1`, [tmp]);
      await c.query('ALTER TABLE clinical_notes ENABLE TRIGGER clinical_notes_immutable');
    });
    expect((await ana.req('GET', `/notes/${tmp}`)).body.integra).toBe(false);
  });

  it('no se escriben notas de fechas futuras ni a pacientes ajenos', async () => {
    expect((await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: '2999-01-01', content })).status).toBe(400);
    expect((await luis.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), content })).status).toBe(404);
    expect((await t.director.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), content })).status).toBe(403);
  });
});

describe('compartir notas (D4)', () => {
  it('solicitud → propuesta del autor → aprobación de Dirección → aviso y acceso', async () => {
    const req = await perez.req('POST', `/patients/${id.p}/share-requests`, { authorId: id.ana, reason: 'Ajuste de medicación' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    id.share = req.body.id;
    // Solo una abierta a la vez
    expect((await perez.req('POST', `/patients/${id.p}/share-requests`, { authorId: id.ana, reason: 'Otra vez' })).status).toBe(409);
    const anaNotices = (await ana.req('GET', '/notifications')).body;
    expect(anaNotices[0]).toMatchObject({ kind: 'SHARE_REQUESTED', link: '/compartir' });
    expect(anaNotices[0].title).toMatch(/Dr. Juan Pérez solicita acceso a tus notas de Carla Ruiz/);

    expect((await perez.req('POST', `/shares/${id.share}/propose`, { scope: 'TODAS', validDays: 30, reason: 'Me la apruebo' })).status).toBe(403);
    expect((await t.director.req('POST', `/shares/${id.share}/approve`, {})).status).toBe(400);   // aún no hay propuesta
    const prop = await ana.req('POST', `/shares/${id.share}/propose`, { scope: 'TODAS', validDays: 30, reason: 'Para el ajuste de medicación' });
    expect(prop.status, JSON.stringify(prop.body)).toBe(201);
    expect((await t.director.req('GET', '/notifications/unread-count')).body.sinLeer).toBeGreaterThan(0);
    expect((await perez.req('GET', `/notes/${id.n1}`)).status).toBe(404);   // propuesta aún sin aprobar

    expect((await ana.req('POST', `/shares/${id.share}/approve`, {})).status).toBe(403);
    expect((await t.director.req('POST', `/shares/${id.share}/approve`, { reason: 'Procede' })).status).toBe(201);
    const granted = (await perez.req('GET', '/notifications')).body.find((n: any) => n.kind === 'SHARE_GRANTED');
    expect(granted.title).toMatch(/Ya puedes consultar las notas de Psic. Ana López sobre Carla Ruiz/);
    expect(granted.body).toMatch(/Acceso vigente hasta el/);

    const n = await perez.req('GET', `/notes/${id.n1}`);
    expect(n.status).toBe(200);
    expect(n.body.acceso).toBe('CONCESION');
    expect(n.body.adendas).toHaveLength(1);
    expect((await perez.req('GET', `/patients/${id.p}/notes`)).body.notas.map((x: any) => x.acceso)).toContain('CONCESION');
    const log = (await t.director.req('GET', '/audit?action=VIEW')).body;
    expect((log.items ?? log).some((e: any) => e.access_basis === `CONCESION:${id.share}`)).toBe(true);
    // Leer no da derecho a escribir: Pérez no puede agregar adendas a la nota de Ana
    expect((await perez.req('POST', `/notes/${id.n1}/addenda`, { text: 'Comentario del psiquiatra' })).status).toBe(403);
  });

  it('el autor revoca y el acceso desaparece', async () => {
    expect((await ana.req('POST', `/shares/${id.share}/revoke`, { reason: 'Ya no es necesario' })).status).toBe(201);
    expect((await perez.req('GET', `/notes/${id.n1}`)).status).toBe(404);
    const shares = (await t.director.req('GET', '/shares')).body;
    expect(shares.find((s: any) => s.id === id.share)).toMatchObject({ status: 'REVOCADA', vigente: false, paciente: 'Carla Ruiz' });
  });

  it('propuesta directa de notas seleccionadas; Dirección puede rechazar con motivo', async () => {
    expect((await ana.req('POST', `/patients/${id.p}/shares`, { granteeId: id.luis, scope: 'TODAS', validDays: 7, reason: 'Supervisión' })).status).toBe(403);
    expect((await ana.req('POST', `/patients/${id.p}/shares`, { granteeId: id.perez, scope: 'SELECCION', noteIds: [], validDays: 7, reason: 'Interconsulta' })).status).toBe(400);
    const r = await ana.req('POST', `/patients/${id.p}/shares`, { granteeId: id.perez, scope: 'SELECCION', noteIds: [id.n1], validDays: 7, reason: 'Interconsulta' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await t.director.req('POST', `/shares/${r.body.id}/reject`, { reason: 'No' })).status).toBe(400);   // motivo muy corto
    expect((await t.director.req('POST', `/shares/${r.body.id}/reject`, { reason: 'Falta justificar la interconsulta' })).status).toBe(201);
    expect((await perez.req('GET', `/notes/${id.n1}`)).status).toBe(404);
    expect((await ana.req('GET', '/notifications')).body[0].kind).toBe('SHARE_REJECTED');
  });

  it('el autor puede declinar una solicitud', async () => {
    const req = await perez.req('POST', `/patients/${id.p}/share-requests`, { authorId: id.ana, reason: 'Revisión' });
    expect((await ana.req('POST', `/shares/${req.body.id}/decline`, { reason: 'Prefiero comentarlo en junta clínica' })).status).toBe(201);
    expect((await perez.req('GET', '/notifications')).body[0]).toMatchObject({ kind: 'SHARE_DECLINED', body: 'Prefiero comentarlo en junta clínica' });
  });

  it('los avisos se marcan como leídos', async () => {
    const before = (await perez.req('GET', '/notifications/unread-count')).body.sinLeer;
    expect(before).toBeGreaterThan(0);
    // Solo los que llevan a otra página: no cambia nada
    expect((await perez.req('POST', '/notifications/read-all?link=/agenda')).body.marcados).toBe(0);
    expect((await perez.req('GET', '/notifications/unread-count')).body.sinLeer).toBe(before);
    await perez.req('POST', '/notifications/read-all?link=/compartir');
    expect((await perez.req('GET', '/notifications/unread-count')).body.sinLeer).toBeLessThan(before);
    await perez.req('POST', '/notifications/read-all');
    expect((await perez.req('GET', '/notifications/unread-count')).body.sinLeer).toBe(0);
  });
});

describe('D11: tras el alta', () => {
  it('el autor conserva la lectura de sus notas y de la ficha, pero ya no escribe', async () => {
    expect((await ana.req('POST', `/assignments/${id.aAna}/status`, { status: 'ALTA', reason: 'Objetivos cumplidos' })).status).toBe(201);
    const n = await ana.req('GET', `/notes/${id.n1}`);
    expect(n.status).toBe(200);
    expect((await ana.req('GET', `/patients/${id.p}/clinical`)).body.acceso).toBe('SOLO_LECTURA');
    const w = await ana.req('POST', `/patients/${id.p}/notes`, { sessionDate: today(), content });
    expect(w.status).toBe(403);
    expect(w.body.message).toMatch(/solo lectura/);
    expect((await ana.req('POST', `/notes/${id.n1}/addenda`, { text: 'Adenda después del alta' })).status).toBe(403);
    expect((await ana.req('PUT', `/patients/${id.p}/clinical`, { data: {}, riskLevel: 'SIN_RIESGO', version: 2 })).status).toBe(403);
    expect((await ana.req('GET', `/patients/${id.p}/notes`)).body.puedeEscribir).toBe(false);
  });
});
