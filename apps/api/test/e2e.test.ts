/**
 * Pruebas de punta a punta contra un Postgres real (base temporal).
 * Cubren: login, bloqueo por intentos, MFA obligatoria, cambio de contraseña
 * temporal, rotación de sesión, RBAC por rol, desactivación y bitácora.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import * as OTPAuth from 'otpauth';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
// @ts-expect-error módulo JS sin tipos
import { migrate } from '@clinica/db/scripts/migrate.mjs';
// @ts-expect-error módulo JS sin tipos
import { seed } from '@clinica/db/scripts/seed.mjs';
import { createApp } from '../src/app.factory';
import { loadConfig } from '../src/config';

process.env.NODE_ENV = 'test';
const ADMIN = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
const DB = `clinica_e2e_${process.pid}`;
const dbUrl = (user?: string, pw?: string) => {
  const u = new URL(ADMIN); u.pathname = `/${DB}`;
  if (user) { u.username = user; u.password = pw ?? ''; }
  return u.toString();
};

let app: NestFastifyApplication;
let ipCounter = 1;

/** Cliente con "navegador" propio: guarda la cookie de sesión y usa su propia IP. */
class Client {
  cookie = '';
  ip = `10.0.0.${ipCounter++}`;
  async req(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: method as any, url, payload: payload as any,
      headers: { cookie: this.cookie, 'x-forwarded-for': this.ip, ...headers },
    });
    const set = res.headers['set-cookie'];
    const sid = [set].flat().find((c) => c?.startsWith('clinica_sid='));
    if (sid) this.cookie = sid.split(';')[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }
}

const totpFor = (secret: string, offsetSeconds = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), period: 30 })
    .generate({ timestamp: Date.now() + offsetSeconds * 1000 });

/** Primer ingreso completo: login → configurar MFA → cambiar contraseña temporal. */
async function onboard(email: string, tempPassword: string, newPassword = 'ContrasenaSegura123') {
  const c = new Client();
  expect((await c.req('POST', '/auth/login', { email, password: tempPassword })).body.siguientePaso).toBe('CONFIGURAR_MFA');
  const setup = await c.req('POST', '/auth/mfa/setup');
  expect(setup.status).toBe(200);
  const code = totpFor(setup.body.secreto);
  expect((await c.req('POST', '/auth/mfa/activate', { code })).status).toBe(200);
  expect((await c.req('POST', '/auth/password', { currentPassword: tempPassword, newPassword })).status).toBe(200);
  return { client: c, secret: setup.body.secreto as string, password: newPassword, usedCode: code };
}

let director: Awaited<ReturnType<typeof onboard>>;
const DIRECTOR_PW = 'TemporalDirector1';

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await admin.end();
  await migrate(dbUrl(), 'e2e-app-pw');
  await seed({ url: dbUrl(), clinic: 'Clínica Prueba', email: 'director@clinica.mx', name: 'Dirección Prueba', password: DIRECTOR_PW });
  // El seed con contraseña explícita no obliga a cambiarla; forzamos el flujo real.
  const owner = new pg.Client({ connectionString: dbUrl() });
  await owner.connect();
  await owner.query('UPDATE auth.credentials SET must_change = true');
  await owner.end();

  app = await createApp(loadConfig({
    DATABASE_URL: dbUrl('clinica_app', 'e2e-app-pw'),
    MASTER_KEY_V1: randomBytes(32).toString('base64'),
    COOKIE_SECURE: 'false',
  }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app?.close();
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  await admin.end();
});

describe('autenticación', () => {
  it('health es público; lo demás exige sesión', async () => {
    const c = new Client();
    expect((await c.req('GET', '/health')).status).toBe(200);
    expect((await c.req('GET', '/auth/me')).status).toBe(401);
    expect((await c.req('GET', '/users')).status).toBe(401);
  });

  it('rechaza contraseña incorrecta y correos inexistentes con el mismo mensaje', async () => {
    const c = new Client();
    const a = await c.req('POST', '/auth/login', { email: 'director@clinica.mx', password: 'mala' });
    const b = await c.req('POST', '/auth/login', { email: 'nadie@clinica.mx', password: 'mala' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.message).toBe(b.body.message);
  });

  it('sin MFA verificada no se accede a nada más que a completar MFA', async () => {
    const c = new Client();
    await c.req('POST', '/auth/login', { email: 'director@clinica.mx', password: DIRECTOR_PW });
    const r = await c.req('GET', '/users');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('MFA_REQUIRED');
    expect((await c.req('GET', '/auth/me')).body.mfa.verificadaEnEstaSesion).toBe(false);
  });

  it('primer ingreso de Dirección: MFA + cambio de contraseña obligatorio', async () => {
    const c = new Client();
    await c.req('POST', '/auth/login', { email: 'director@clinica.mx', password: DIRECTOR_PW });
    const setup = await c.req('POST', '/auth/mfa/setup');
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);
    const preMfaCookie = c.cookie;
    const code = totpFor(setup.body.secreto);
    expect((await c.req('POST', '/auth/mfa/activate', { code })).status).toBe(200);
    // La sesión se rota al elevar privilegios: la cookie previa ya no sirve.
    expect(c.cookie).not.toBe(preMfaCookie);
    const stale = new Client(); stale.cookie = preMfaCookie;
    expect((await stale.req('GET', '/auth/me')).status).toBe(401);

    const blocked = await c.req('GET', '/users');
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await c.req('POST', '/auth/password', { currentPassword: DIRECTOR_PW, newPassword: 'corta' })).status).toBe(400);
    expect((await c.req('POST', '/auth/password', { currentPassword: DIRECTOR_PW, newPassword: 'DirectorSeguro2026' })).status).toBe(200);
    expect((await c.req('GET', '/users')).status).toBe(200);
    director = { client: c, secret: setup.body.secreto, password: 'DirectorSeguro2026', usedCode: code };
  });

  it('el mismo código TOTP no se puede reutilizar', async () => {
    const c = new Client();
    await c.req('POST', '/auth/login', { email: 'director@clinica.mx', password: director.password });
    const r = await c.req('POST', '/auth/mfa/verify', { code: director.usedCode });
    expect(r.status).toBe(401);
    // Un código del siguiente periodo sí es válido.
    expect((await c.req('POST', '/auth/mfa/verify', { code: totpFor(director.secret, 30) })).status).toBe(200);
    expect((await c.req('GET', '/auth/me')).body.roles).toEqual(['DIRECCION']);
  });

  it('rechaza escrituras desde otro origen (CSRF)', async () => {
    const r = await director.client.req('POST', '/auth/logout', undefined, { origin: 'https://malicioso.example' });
    expect(r.status).toBe(403);
  });
});

describe('gestión de usuarios y RBAC', () => {
  let recepcion: Awaited<ReturnType<typeof onboard>>;
  let psicologa: Awaited<ReturnType<typeof onboard>>;
  let psicologaId: string;

  it('Dirección crea usuarios; los roles clínicos exigen perfil profesional', async () => {
    const sinPerfil = await director.client.req('POST', '/users', {
      email: 'psi@clinica.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'] });
    expect(sinPerfil.status).toBe(400);

    const rec = await director.client.req('POST', '/users', {
      email: 'recepcion@clinica.mx', fullName: 'Recepción Uno', roles: ['RECEPCION'] });
    expect(rec.status).toBe(201);
    expect(rec.body.contrasenaTemporal).toHaveLength(16);

    const psi = await director.client.req('POST', '/users', {
      email: 'psi@clinica.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
      professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } });
    expect(psi.status).toBe(201);
    expect(psi.body.usuario.perfil.professional_license).toBe('12345678');
    psicologaId = psi.body.usuario.id;

    const dup = await director.client.req('POST', '/users', {
      email: 'PSI@clinica.mx', fullName: 'Otra', roles: ['RECEPCION'] });
    expect(dup.status).toBe(409);

    recepcion = await onboard('recepcion@clinica.mx', rec.body.contrasenaTemporal);
    psicologa = await onboard('psi@clinica.mx', psi.body.contrasenaTemporal);
  });

  it('Recepción y Psicología no administran usuarios ni ven la bitácora', async () => {
    for (const u of [recepcion, psicologa]) {
      expect((await u.client.req('GET', '/users')).status).toBe(403);
      expect((await u.client.req('POST', '/users', { email: 'x@x.mx', fullName: 'X', roles: ['DIRECCION'] })).status).toBe(403);
      expect((await u.client.req('GET', '/audit')).status).toBe(403);
      expect((await u.client.req('GET', '/staff')).status).toBe(200);
    }
    // Los roles llegan como arreglo (no como literal de Postgres "{...}").
    const staff = (await recepcion.client.req('GET', '/staff')).body;
    expect(staff.find((s: any) => s.full_name === 'Ana López').roles).toEqual(['PSICOLOGIA']);
    const users = (await director.client.req('GET', '/users')).body;
    expect(users.find((u: any) => u.email === 'recepcion@clinica.mx').roles).toEqual(['RECEPCION']);
  });

  it('/auth/me expone permisos para que el frontend arme su vista', async () => {
    const me = (await recepcion.client.req('GET', '/auth/me')).body;
    expect(me.permisos).toContain('agenda:manage_all');
    expect(me.permisos).not.toContain('clinical_shared:read');
    const mePsi = (await psicologa.client.req('GET', '/auth/me')).body;
    expect(mePsi.permisos).toContain('clinical_notes:write_own');
    expect(mePsi.permisos).not.toContain('prescriptions:write');
  });

  it('Dirección no puede quitarse su propio rol de Dirección', async () => {
    const me = (await director.client.req('GET', '/auth/me')).body;
    const r = await director.client.req('PATCH', `/users/${me.id}`, { roles: ['PSICOLOGIA'] });
    expect(r.status).toBe(400);
  });

  it('desactivar a un usuario cierra sus sesiones al instante', async () => {
    expect((await director.client.req('PATCH', `/users/${psicologaId}`, { status: 'INACTIVO' })).status).toBe(200);
    expect((await psicologa.client.req('GET', '/auth/me')).status).toBe(401);
    const again = new Client();
    expect((await again.req('POST', '/auth/login', { email: 'psi@clinica.mx', password: psicologa.password })).status).toBe(401);
  });

  it('5 intentos fallidos bloquean la cuenta temporalmente', async () => {
    const c = new Client();
    for (let i = 0; i < 5; i++) await c.req('POST', '/auth/login', { email: 'recepcion@clinica.mx', password: 'incorrecta' });
    const r = await c.req('POST', '/auth/login', { email: 'recepcion@clinica.mx', password: recepcion.password });
    expect(r.status).toBe(401);
    // Dirección puede desbloquear restableciendo la contraseña.
    const list = (await director.client.req('GET', '/users')).body;
    const rec = list.find((u: any) => u.email === 'recepcion@clinica.mx');
    expect(rec.locked_until).not.toBeNull();
    const reset = await director.client.req('POST', `/users/${rec.id}/reset-password`);
    expect(reset.status).toBe(200);
    expect((await new Client().req('POST', '/auth/login', { email: 'recepcion@clinica.mx', password: reset.body.contrasenaTemporal })).status).toBe(200);
  });
});

describe('bitácora de auditoría', () => {
  it('registra accesos y cambios, y la cadena está íntegra', async () => {
    const { body } = await director.client.req('GET', '/audit?limit=200');
    const actions = body.items.map((i: any) => i.action);
    for (const a of ['LOGIN_FAILED', 'LOGIN_PASSWORD_OK', 'MFA_ENROLLED', 'LOGIN', 'PASSWORD_CHANGED',
                     'USER_CREATED', 'PASSWORD_RESET', 'DB_INSERT', 'DB_UPDATE']) {
      expect(actions, a).toContain(a);
    }
    // Nunca se guardan secretos ni contraseñas en los detalles.
    const details = JSON.stringify(body.items.map((i: any) => i.details));
    for (const sensitive of [director.secret, director.password, DIRECTOR_PW, 'password_hash', 'mfa_secret']) {
      expect(JSON.stringify(body)).not.toContain(sensitive);
    }
    expect(details).not.toMatch(/"(password|secreto|hash)"/i);
    expect((await director.client.req('GET', '/audit/verify')).body).toEqual({ integra: true, primerRegistroAlterado: null });
  });

  it('filtra por acción', async () => {
    const { body } = await director.client.req('GET', '/audit?action=USER_CREATED');
    expect(body.items.length).toBe(2);
    expect(body.items.every((i: any) => i.action === 'USER_CREATED')).toBe(true);
  });
});

describe('cookie de sesión con HTTPS', () => {
  it('lleva el prefijo __Host- y solo esa cookie abre sesión', async () => {
    const secure = await createApp(loadConfig({
      DATABASE_URL: dbUrl('clinica_app', 'e2e-app-pw'),
      MASTER_KEY_V1: randomBytes(32).toString('base64'),
      COOKIE_SECURE: 'true',
    }));
    await secure.init();
    const http = secure.getHttpAdapter().getInstance();
    await http.ready();
    try {
      const login = await http.inject({ method: 'POST', url: '/auth/login', headers: { 'x-forwarded-for': '10.9.9.9' },
        payload: { email: 'director@clinica.mx', password: director.password } });
      expect(login.statusCode).toBe(200);
      const set = [login.headers['set-cookie']].flat().find((c) => c?.startsWith('__Host-clinica_sid='))!;
      expect(set).toMatch(/; Path=\//);
      expect(set).toMatch(/; Secure/);
      expect(set).toMatch(/; HttpOnly/);
      expect(set).not.toMatch(/Domain=/i);
      const token = set.split(';')[0].split('=')[1];
      // Con la cookie correcta hay sesión (/auth/me se permite aun sin MFA); con el nombre sin prefijo, no (401).
      expect((await http.inject({ method: 'GET', url: '/auth/me', headers: { cookie: `__Host-clinica_sid=${token}` } })).statusCode).toBe(200);
      expect((await http.inject({ method: 'GET', url: '/auth/me', headers: { cookie: `clinica_sid=${token}` } })).statusCode).toBe(401);
    } finally {
      await secure.close();
    }
  });
});
