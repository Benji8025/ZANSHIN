/** Utilidades para pruebas de punta a punta: base temporal, app y "navegadores" con cookie. */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import * as OTPAuth from 'otpauth';
import { expect } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
// @ts-expect-error módulo JS sin tipos
import { migrate } from '@clinica/db/scripts/migrate.mjs';
// @ts-expect-error módulo JS sin tipos
import { seed } from '@clinica/db/scripts/seed.mjs';
import { createApp } from '../src/app.factory';
import { loadConfig } from '../src/config';

process.env.NODE_ENV = 'test';
const ADMIN = process.env.TEST_PG_ADMIN_URL ?? 'postgres://postgres@localhost:5432/postgres';
let ipCounter = 1;

export class Client {
  cookie = '';
  ip = `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
  constructor(private readonly app: NestFastifyApplication) {}
  async req(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.getHttpAdapter().getInstance().inject({
      method: method as any, url, payload: payload as any,
      headers: { cookie: this.cookie, 'x-forwarded-for': this.ip, ...headers },
    });
    const sid = [res.headers['set-cookie']].flat().find((c) => c?.startsWith('clinica_sid='));
    if (sid) this.cookie = sid.split(';')[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  }
  /** Respuesta sin interpretar (PDF, archivos). */
  async raw(method: string, url: string) {
    return this.app.getHttpAdapter().getInstance().inject({
      method: method as any, url, headers: { cookie: this.cookie, 'x-forwarded-for': this.ip } });
  }
}

export const totpFor = (secret: string, offsetSeconds = 0) =>
  new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), period: 30 })
    .generate({ timestamp: Date.now() + offsetSeconds * 1000 });

export async function startTestApp(name: string, env: Record<string, string> = {}) {
  const db = `${name}_${process.pid}`;
  const url = (user?: string, pw?: string) => {
    const u = new URL(ADMIN); u.pathname = `/${db}`;
    if (user) { u.username = user; u.password = pw ?? ''; }
    return u.toString();
  };
  const admin = new pg.Client({ connectionString: ADMIN });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${db}`);
  await admin.end();
  await migrate(url(), 'e2e-app-pw');
  await seed({ url: url(), clinic: 'Clínica Prueba', email: 'director@clinica.mx', name: 'Dirección', password: 'DirectorSeguro2026' });

  const app = await createApp(loadConfig({
    DATABASE_URL: url('clinica_app', 'e2e-app-pw'),
    MASTER_KEY_V1: randomBytes(32).toString('base64'),
    COOKIE_SECURE: 'false',
    REMINDER_WORKER: 'off',
    ...env,
  }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  /** Primer ingreso: login → MFA → (si aplica) cambio de contraseña. Devuelve un cliente listo. */
  async function onboard(email: string, password: string) {
    const c = new Client(app);
    expect((await c.req('POST', '/auth/login', { email, password })).status).toBe(200);
    const setup = await c.req('POST', '/auth/mfa/setup');
    const act = await c.req('POST', '/auth/mfa/activate', { code: totpFor(setup.body.secreto) });
    expect(act.status).toBe(200);
    if (act.body.debeCambiarContrasena) {
      expect((await c.req('POST', '/auth/password', { currentPassword: password, newPassword: 'ContrasenaSegura123' })).status).toBe(200);
    }
    return c;
  }

  const director = await onboard('director@clinica.mx', 'DirectorSeguro2026');

  /** Dirección crea un usuario y se hace su primer ingreso. */
  async function createUser(body: Record<string, unknown>) {
    const r = await director.req('POST', '/users', body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.usuario.id as string, client: await onboard(body.email as string, r.body.contrasenaTemporal) };
  }

  async function stop() {
    await app.close();
    const a = new pg.Client({ connectionString: ADMIN });
    await a.connect();
    await a.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await a.end();
  }

  return { app, director, onboard, createUser, stop, ownerUrl: url() };
}
