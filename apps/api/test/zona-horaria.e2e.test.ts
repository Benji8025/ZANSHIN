// Las fechas que calcula Postgres (inicio de asignaciones, altas) deben ser del calendario
// de la clínica, no de UTC.
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DbService } from '../src/db/db.service';
import { startTestApp } from './harness';

let t: Awaited<ReturnType<typeof startTestApp>>;
beforeAll(async () => { t = await startTestApp('clinica_tz_e2e'); });
afterAll(async () => { await t?.stop(); });

it('current_date usa la zona horaria de la clínica', async () => {
  // Una zona cuya fecha siempre difiere de la de UTC ahora mismo: UTC-12 por la mañana (UTC), UTC+14 por la tarde.
  const tz = new Date().getUTCHours() < 12 ? 'Etc/GMT+12' : 'Pacific/Kiritimati';
  const owner = new pg.Client({ connectionString: t.ownerUrl });
  await owner.connect();
  await owner.query('UPDATE clinics SET timezone = $1', [tz]);
  await owner.end();
  (t.app.get(DbService) as unknown as { clinicTz: Map<string, string> }).clinicTz.clear();

  const { id: anaId } = await t.createUser({ email: 'ana@tz.mx', fullName: 'Ana', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana' } });
  const p = await t.director.req('POST', '/patients', { firstName: 'Zona', lastName: 'Horaria', assignTo: [anaId] });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  const detail = (await t.director.req('GET', `/patients/${p.body.id}`)).body;
  const started = String(detail.equipo_tratante[0].desde).slice(0, 10);
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const utc = new Date().toISOString().slice(0, 10);
  expect(local).not.toBe(utc);
  expect(started).toBe(local);
});
