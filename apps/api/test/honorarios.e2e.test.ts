// Honorarios: porcentaje por profesional (lo define Dirección, con vigencia) sobre el monto fijo de cada sesión.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client, beto: Client;
const id: Record<string, string> = {};
let yesterday = '', today = '', month = '';
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
/** Cita de ayer (hora local de la clínica) con el status indicado. */
const appointment = async (pro: string, client: Client, svc: string, hour: number, status: 'ASISTIO' | 'NO_ASISTIO') => {
  const a = await owner((c) => c.query(
    `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
     SELECT p.clinic_id, $1, $2, $3, tstzrange(s, s + interval '1 hour'), 'EN_LINEA'
       FROM patients p JOIN clinics cl ON cl.id = p.clinic_id,
            LATERAL (SELECT ((date_trunc('day', now() AT TIME ZONE cl.timezone) - interval '1 day' + make_interval(hours => $4::int))
                             AT TIME ZONE cl.timezone) AS s) x
      WHERE p.id = $1 RETURNING id`, [id.p, pro, svc, hour]).then((r) => r.rows[0].id as string));
  const r = await client.req('POST', `/appointments/${a}/status`, { status });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};

beforeAll(async () => {
  t = await startTestApp('clinica_honorarios_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Rocío Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  ({ id: id.beto, client: beto } = await t.createUser({ email: 'beto@c.mx', fullName: 'Beto Ruiz', roles: ['PSIQUIATRIA'],
    professionalProfile: { discipline: 'PSIQUIATRIA', displayName: 'Dr. Beto Ruiz', professionalLicense: '87654321' } }));
  id.p = (await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', sex: 'F', assignTo: [id.ana, id.beto] })).body.id;
  id.psi = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 60, priceMxn: 1000 })).body.id;
  id.psq = (await t.director.req('POST', '/service-types', { name: 'Consulta psiquiátrica', discipline: 'PSIQUIATRIA', durationMinutes: 60, priceMxn: 1500 })).body.id;
  ({ yesterday, today } = await owner((c) => c.query(
    `SELECT ((now() AT TIME ZONE timezone)::date - 1)::text AS yesterday, (now() AT TIME ZONE timezone)::date::text AS today FROM clinics`).then((r) => r.rows[0])));
  month = yesterday.slice(0, 7);
});
afterAll(async () => { await t?.stop(); });

describe('porcentajes', () => {
  it('solo Dirección define el porcentaje de cada profesional, con fecha de inicio', async () => {
    const body = { userId: id.ana, pct: 40, validFrom: yesterday };
    expect((await rec.req('POST', '/fees/rates', body)).status).toBe(403);
    expect((await ana.req('POST', '/fees/rates', body)).status).toBe(403);
    expect((await t.director.req('POST', '/fees/rates', { ...body, pct: 120 })).status).toBe(400);
    expect((await t.director.req('POST', '/fees/rates', { ...body, userId: id.p })).status).toBe(404);   // no es profesional
    expect((await t.director.req('POST', '/fees/rates', { ...body, pct: 35 })).status).toBe(201);
    expect((await t.director.req('POST', '/fees/rates', body)).status).toBe(201);   // misma fecha: corrige
    // a partir de hoy sube; no cambia lo de ayer
    expect((await t.director.req('POST', '/fees/rates', { userId: id.ana, pct: 50, validFrom: today, note: 'Aumento anual' })).status).toBe(201);
    const r = await t.director.req('GET', '/fees/rates');
    expect(r.status).toBe(200);
    const a = r.body.professionals.find((x: any) => x.id === id.ana);
    expect(a).toMatchObject({ name: 'Psic. Ana López', currentPct: 50 });
    expect(a.history.map((h: any) => h.pct)).toEqual([50, 40]);
    expect(r.body.professionals.find((x: any) => x.id === id.beto).currentPct).toBeNull();
    expect((await ana.req('GET', '/fees/rates')).status).toBe(403);
  });
});

describe('reporte del mes', () => {
  it('calcula sobre el monto fijo de cada sesión; paquete = precio ÷ sesiones; inasistencias opcionales', async () => {
    await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150 });
    // Ana: una sesión normal, una con 200 de descuento, una cubierta por paquete (4 por 3,200 → 800) y una inasistencia (1,500).
    await appointment(id.ana, ana, id.psi, 9, 'ASISTIO');
    await appointment(id.ana, ana, id.psi, 10, 'ASISTIO');
    const acct = (await rec.req('GET', `/patients/${id.p}/account`)).body;
    const second = acct.charges.find((c: any) => c.kind === 'SESION' && Number(c.discount) === 0 && c.id !== acct.charges[0]?.id) ?? acct.charges[1];
    expect((await rec.req('POST', `/charges/${second.id}/discount`, { amount: 200, reason: 'Convenio empresa' })).status).toBe(200);
    expect((await rec.req('POST', `/patients/${id.p}/packages`, { name: 'Paquete 4 sesiones', discipline: 'PSICOLOGIA', sessionsTotal: 4, price: 3200 })).status).toBe(201);
    await appointment(id.ana, ana, id.psi, 11, 'ASISTIO');
    await appointment(id.ana, ana, id.psi, 12, 'NO_ASISTIO');
    // Beto: una consulta, sin porcentaje definido.
    await appointment(id.beto, beto, id.psq, 13, 'ASISTIO');
    await rec.req('POST', `/patients/${id.p}/payments`, { amount: 1000, method: 'TRANSFERENCIA' });

    // Por defecto se paga por paciente atendido: la inasistencia no cuenta.
    const r0 = await t.director.req('GET', `/fees/report?month=${month}&userId=${id.ana}`);
    expect(r0.body.includeNoShows).toBe(false);
    expect(r0.body.summary).toEqual([expect.objectContaining({ professionalId: id.ana, noShows: 0, base: 2600, fee: 1040 })]);

    // Si Dirección decide incluir las inasistencias cobradas:
    expect((await t.director.req('PUT', '/fees/settings', { includeNoShows: true })).status).toBe(200);
    const r = await t.director.req('GET', `/fees/report?month=${month}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sa = r.body.summary.find((s: any) => s.professionalId === id.ana);
    // base: 1000 + 800 + 800 (paquete) + 1500 (inasistencia) = 4100; 40 % = 1640
    expect(sa).toMatchObject({ sessions: 3, noShows: 1, base: 4100, fee: 1640, missingRate: 0, pcts: [40] });
    const pkg = r.body.lines.find((l: any) => l.professionalId === id.ana && l.byPackage);
    expect(pkg).toMatchObject({ base: 800, pct: 40, fee: 320 });
    expect(r.body.summary.find((s: any) => s.professionalId === id.beto)).toMatchObject({ sessions: 1, base: 1500, fee: 0, missingRate: 1 });
    expect(r.body.lines.find((l: any) => l.professionalId === id.beto)).toMatchObject({ pct: null, fee: null });
    expect(r.body.lines.reduce((s: number, l: any) => s + l.collected, 0)).toBeGreaterThan(0);

    expect((await t.director.req('PUT', '/fees/settings', { includeNoShows: false })).status).toBe(200);
  });

  it('cada profesional ve solo lo suyo; Recepción no ve honorarios', async () => {
    const r = await ana.req('GET', `/fees/report?month=${month}`);
    expect(r.status).toBe(200);
    expect(r.body.own).toBe(true);
    expect(new Set(r.body.lines.map((l: any) => l.professionalId))).toEqual(new Set([id.ana]));
    expect((await ana.req('GET', `/fees/report?month=${month}&userId=${id.beto}`)).status).toBe(400);
    expect((await beto.req('GET', `/fees/report?month=${month}`)).body.lines).toHaveLength(1);
    expect((await rec.req('GET', `/fees/report?month=${month}`)).status).toBe(403);
    // ni leyendo la tabla directo
    const leaked = await owner(async (c) => {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE clinica_app`);
      await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.clinic_id', (SELECT clinic_id::text FROM users WHERE id = $1::uuid), true),
                            set_config('app.roles', 'PSICOLOGIA', true)`, [id.ana]);
      const n = (await c.query(`SELECT count(*)::int AS n FROM fee_lines($1, $2) WHERE professional_id <> $3::uuid`, [`${month}-01`, `${month}-28`, id.ana])).rows[0].n;
      await c.query('ROLLBACK');
      return n;
    });
    expect(leaked).toBe(0);
  });

  it('exporta CSV para nómina', async () => {
    const r = await t.director.raw('GET', `/fees/report.csv?month=${month}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    const lines = r.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Profesional,Fecha,Tipo,Paciente,Concepto,Base,Porcentaje,Honorario,Cobrado,Por paquete');
    expect(lines).toHaveLength(5);   // encabezado + 3 sesiones de Ana + 1 de Beto (la inasistencia no cuenta)
    expect(lines.some((l: string) => l.includes('sin definir'))).toBe(true);
    expect((await ana.raw('GET', `/fees/report.csv?month=${month}`)).statusCode).toBe(200);
  });
});
