// Fase 5e: tableros de Dirección (solo cifras agregadas).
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
const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date());
let day = 0;
/** Cita de hoy hacia atrás, sin salir del mes en curso. */
const appt = (patient: string) => owner((c) => c.query(
  `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
   SELECT clinic_id, $1, $2, $3, tstzrange(greatest(date_trunc('month', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City' + interval '1 hour',
                                                    date_trunc('hour', now()) - make_interval(hours => $4::int + 2)),
                                           greatest(date_trunc('month', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City' + interval '1 hour',
                                                    date_trunc('hour', now()) - make_interval(hours => $4::int + 2)) + interval '1 minute' * (10 + $4::int)), 'EN_LINEA'
     FROM patients WHERE id = $1 RETURNING id`, [patient, id.ana, id.svc, day++]).then((r) => r.rows[0].id as string));

beforeAll(async () => {
  t = await startTestApp('clinica_tableros_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 60, priceMxn: 800 })).body.id;
  for (const n of ['Carla', 'Diego']) {
    id[n] = (await rec.req('POST', '/patients', { firstName: n, lastName: 'Prueba', birthDate: '1990-01-01', sex: 'F', assignTo: [id.ana] })).body.id;
  }
});
afterAll(async () => { await t?.stop(); });

describe('tableros', () => {
  it('solo Dirección los ve; cuadran con lo registrado y no llevan nombres de pacientes', async () => {
    for (const [p, st] of [['Carla', 'ASISTIO'], ['Carla', 'ASISTIO'], ['Diego', 'ASISTIO'], ['Diego', 'NO_ASISTIO'], ['Carla', 'CANCELO']] as const) {
      const a = await appt(id[p]);
      const r = await (st === 'CANCELO' ? rec : ana).req('POST', `/appointments/${a}/status`, { status: st, ...(st === 'CANCELO' ? { reason: 'Se enfermó' } : {}) });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    expect((await rec.req('POST', `/patients/${id.Carla}/payments`, { amount: 1000, method: 'TRANSFERENCIA' })).status).toBe(201);
    expect((await rec.req('POST', `/patients/${id.Diego}/payments`, { amount: 300, method: 'TARJETA_DEBITO' })).status).toBe(201);

    expect((await rec.req('GET', `/reports/dashboard?month=${month}`)).status).toBe(403);
    expect((await ana.req('GET', `/reports/dashboard?month=${month}`)).status).toBe(403);
    expect((await t.director.req('GET', '/reports/dashboard?month=2026-13')).status).toBe(400);
    const r = await t.director.req('GET', `/reports/dashboard?month=${month}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body;
    expect(d.monthly).toHaveLength(12);
    expect(d.monthly.at(-1)).toMatchObject({ month, collected: 1300, charged: 2400, attended: 3, no_show: 1, cancelled: 1 });
    expect(d.kpis).toMatchObject({ collected: 1300, attended: 3, noShowRate: 0.25, cancelled: 1, patientsSeen: 2, newPatients: 2,
      receivable: 1100, invoicedNamed: 0 });
    expect(d.byMethod).toEqual([{ method: 'TRANSFERENCIA', count: 1, total: 1000 }, { method: 'TARJETA_DEBITO', count: 1, total: 300 }]);
    expect(d.byProfessional).toEqual([expect.objectContaining({ profesional: 'Psic. Ana López', attended: 3, no_show: 1, cancelled: 1, patients: 2, charged: 2400 })]);
    expect(d.aging[0]).toMatchObject({ bucket: '0 a 30 días', amount: 1100 });
    expect(JSON.stringify(d)).not.toMatch(/Carla|Diego|Prueba/);
  });
});
