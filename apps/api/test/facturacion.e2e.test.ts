// Fase 5d: facturación CFDI 4.0 en modo PAC (driver simulado: nada sale a internet ni tiene validez fiscal).
// El modo portal del SAT (el de uso normal) se prueba en facturacion-portal.e2e.test.ts.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';
import { MessagingService } from '../src/messaging/messaging.service';
import { splitTax, satVerifyUrl } from '../src/invoicing/sat';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client;
let outbox: MessagingService['outbox'];
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
let day = 1;
const attended = async (svc: string) => {
  const a = await owner((c) => c.query(
    `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
     SELECT clinic_id, $1, $2, $3, tstzrange(date_trunc('hour', now()) - make_interval(days => $4::int),
                                             date_trunc('hour', now()) - make_interval(days => $4::int) + interval '1 hour'), 'EN_LINEA'
       FROM patients WHERE id = $1 RETURNING id`, [id.p, id.ana, svc, day++]).then((r) => r.rows[0].id as string));
  expect((await ana.req('POST', `/appointments/${a}/status`, { status: 'ASISTIO' })).status).toBe(201);
};
const pay = async (amount: number, method = 'TRANSFERENCIA') => {
  const r = await rec.req('POST', `/patients/${id.p}/payments`, { amount, method });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
};
const xmlOf = async (invoiceId: string) => {
  const r = await rec.raw('GET', `/invoices/${invoiceId}/xml`);
  expect(r.statusCode).toBe(200);
  return r.body;
};
const invoicing = async () => (await rec.req('GET', `/patients/${id.p}/invoicing`)).body;
const lastMonth = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return { year: d.getFullYear(), month: d.getMonth() + 1 }; })();

beforeAll(async () => {
  t = await startTestApp('clinica_facturacion_e2e', { INVOICE_MODE: 'pac' });
  outbox = t.app.get(MessagingService).outbox;
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Rocío Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  const p = await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', sex: 'F', assignTo: [id.ana] });
  id.p = p.body.id;
  const s = await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 60, priceMxn: 1160,
    satProductKey: '85121608', tax: 'IVA16' });
  expect(s.status, JSON.stringify(s.body)).toBe(201);
  id.svc = s.body.id;
  id.exempt = (await t.director.req('POST', '/service-types', { name: 'Valoración médica', discipline: 'PSICOLOGIA', durationMinutes: 60,
    priceMxn: 900, tax: 'EXENTO' })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('cálculo', () => {
  it('separa el IVA de un precio con IVA incluido sin perder centavos', () => {
    expect(splitTax(1160, 'IVA16')).toEqual({ subtotal: 1000, iva: 160, total: 1160 });
    for (const total of [99.99, 850, 1234.56, 0.01]) {
      const s = splitTax(total, 'IVA16');
      expect(Math.round((s.subtotal + s.iva) * 100)).toBe(Math.round(total * 100));
      expect(Math.abs(s.iva - s.subtotal * 0.16)).toBeLessThanOrEqual(0.01);
    }
    expect(splitTax(900, 'EXENTO')).toEqual({ subtotal: 900, iva: 0, total: 900 });
    expect(satVerifyUrl({ uuid: 'ab', emitterRfc: 'AAA010101AAA', receiverRfc: 'XAXX010101000', total: 1160, sealTail: 'abcdefgh' }))
      .toContain('tt=0000001160.000000');
  });
});

describe('configuración y datos fiscales', () => {
  it('sin datos fiscales de la clínica no se factura; solo Dirección los captura', async () => {
    await attended(id.svc);
    id.pay1 = await pay(1160);
    const prof = await rec.req('POST', `/patients/${id.p}/tax-profiles`, { rfc: 'ruca900315ab1', legalName: 'Carla Ruiz Castro', taxRegime: '605',
      zip: '06700', cfdiUse: 'D01', email: 'carla@correo.mx' });
    expect(prof.status, JSON.stringify(prof.body)).toBe(201);
    id.prof = prof.body.id;
    const early = await rec.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof });
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/datos fiscales de la clínica/);

    const settings = { legalName: 'Clínica Zanshin', rfc: 'CZA200101AB1', taxRegime: '601', taxZip: '06700', invoiceSeries: 'A', globalSeries: 'G',
      defaultProductKey: '85121800', defaultTax: 'IVA16' };
    expect((await rec.req('PUT', '/invoicing/settings', settings)).status).toBe(403);
    expect((await t.director.req('PUT', '/invoicing/settings', { ...settings, taxRegime: '612' })).status).toBe(400);   // régimen de persona física
    expect((await t.director.req('PUT', '/invoicing/settings', { ...settings, globalSeries: 'A' })).status).toBe(400);
    const r = await t.director.req('PUT', '/invoicing/settings', settings);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await rec.req('GET', '/invoicing/settings')).body).toMatchObject({ ready: true, mode: 'simulado', legalName: 'CLÍNICA ZANSHIN' });
  });

  it('valida RFC, régimen y uso del CFDI; los clínicos no ven nada de facturación', async () => {
    const bad = async (b: Record<string, string>) => (await rec.req('POST', `/patients/${id.p}/tax-profiles`,
      { rfc: 'RUCA900315AB1', legalName: 'Carla Ruiz', taxRegime: '605', zip: '06700', cfdiUse: 'D01', ...b }));
    expect((await bad({ rfc: 'RUCA90031' })).status).toBe(400);
    expect((await bad({ taxRegime: '601' })).body.message).toMatch(/no corresponde a una persona física/);
    expect((await bad({ taxRegime: '616' })).body.message).toMatch(/usa S01/);
    expect((await bad({ rfc: 'XAXX010101000' })).body.message).toMatch(/factura global/);
    expect((await bad({ zip: '0670' })).status).toBe(400);
    expect((await bad({ legalName: 'Carla Ruiz Castro', email: '' })).status).toBe(409);   // ya capturados
    expect((await bad({ cfdiUse: 'S01' })).status).toBe(201);
    expect((await ana.req('GET', `/patients/${id.p}/invoicing`)).status).toBe(403);
    expect((await ana.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof })).status).toBe(403);
  });
});

describe('factura a nombre del paciente', () => {
  it('timbra el pago con el IVA del servicio, la manda por correo y no se puede repetir', async () => {
    const inv = await invoicing();
    expect(inv.payments.find((x: any) => x.id === id.pay1)).toMatchObject({ invoiceable: true });
    const r = await rec.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ folio: `A-${new Date().getFullYear()}-00001`, total: 1160, emailed: true });
    id.inv1 = r.body.id;
    const xml = await xmlOf(id.inv1);
    expect(xml).toContain('Version="4.0"');
    expect(xml).toContain('Rfc="RUCA900315AB1" Nombre="CARLA RUIZ CASTRO" DomicilioFiscalReceptor="06700" RegimenFiscalReceptor="605" UsoCFDI="D01"');
    expect(xml).toMatch(/FormaPago="03"[^>]*SubTotal="1000.00"[^>]*Total="1160.00"[^>]*MetodoPago="PUE"/);
    expect(xml).toContain('ClaveProdServ="85121608"');
    expect(xml).toContain('TasaOCuota="0.160000" Importe="160.000000"');
    expect(xml).toContain(`UUID="${String(r.body.uuid).toUpperCase()}"`);
    const mail = outbox.find((x) => x.to === 'carla@correo.mx')!;
    expect(mail.attachments?.map((x) => x.name)).toEqual([`Factura A-${new Date().getFullYear()}-00001.pdf`, `Factura A-${new Date().getFullYear()}-00001.xml`]);
    const pdf = await rec.raw('GET', `/invoices/${id.inv1}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    expect((await rec.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof })).body.message).toMatch(/ya está en la factura A-/);
    const v = await rec.req('POST', `/payments/${id.pay1}/void`, { reason: 'Se registró dos veces' });
    expect(v.status).toBe(409);
    expect(v.body.message).toMatch(/cancela primero la factura/);
    expect((await invoicing()).payments.find((x: any) => x.id === id.pay1).blocker).toMatch(/Ya está en la factura A-/);
  });

  it('un servicio exento va con IVA exento; un anticipo no se factura', async () => {
    await attended(id.exempt);
    id.pay2 = await pay(1100);   // 900 del servicio + 200 de anticipo
    const r = await rec.req('POST', `/payments/${id.pay2}/invoice`, { taxProfileId: id.prof });
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/\$200\.00 sin aplicar/);
    await rec.req('POST', `/patients/${id.p}/charges`, { description: 'Constancia de asistencia', amount: 200 });
    const ok = await rec.req('POST', `/payments/${id.pay2}/invoice`, { taxProfileId: id.prof, sendEmail: false });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.emailed).toBe(false);
    const xml = await xmlOf(ok.body.id);
    expect(xml).toContain('TipoFactor="Exento"');
    expect(xml).toContain('ClaveProdServ="85121800"');        // el cargo manual usa la clave de la clínica
    expect(xml).toMatch(/SubTotal="1072.41"[^>]*Total="1100.00"/);  // 900 exento + 200 con IVA (172.41 + 27.59)
    id.inv2 = ok.body.id;
  });

  it('corregir datos: timbra otra que sustituye a la anterior y cancela esa con motivo 01', async () => {
    const co = await rec.req('POST', `/patients/${id.p}/tax-profiles`, { rfc: 'EMP010101AB1', legalName: 'Empresa Ejemplo', taxRegime: '601',
      zip: '01000', cfdiUse: 'G03' });
    expect(co.status, JSON.stringify(co.body)).toBe(201);
    const r = await rec.req('POST', `/invoices/${id.inv1}/replace`, { taxProfileId: co.body.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.oldStatus).toBe('CANCELADA');
    const old = (await invoicing()).invoices.find((x: any) => x.id === id.inv1);
    expect(old).toMatchObject({ status: 'CANCELADA', cancel_motive: '01', replaced_by_id: r.body.id });
    const xml = await xmlOf(r.body.id);
    expect(xml).toContain('TipoRelacion="04"');
    expect(xml).toContain(`UUID="${String(old.uuid).toUpperCase()}"`);
    expect(xml).toContain('Rfc="EMP010101AB1"');
    expect(xml).toContain('SubTotal="1000.00"');
    id.inv3 = r.body.id;
    // la cancelada no se sustituye otra vez
    expect((await rec.req('POST', `/invoices/${id.inv1}/replace`, { taxProfileId: co.body.id })).status).toBe(409);
  });

  it('cancelar con motivo libera el pago para anularlo', async () => {
    expect((await rec.req('POST', `/invoices/${id.inv3}/cancel`, { reason: 'Error en el monto' })).status).toBe(400);   // falta el motivo
    const c = await rec.req('POST', `/invoices/${id.inv3}/cancel`, { motive: '02', reason: 'Error en el monto' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.status).toBe('CANCELADA');
    expect((await rec.req('POST', `/invoices/${id.inv3}/cancel`, { motive: '02', reason: 'Otra vez' })).status).toBe(409);
    expect((await rec.raw('GET', `/invoices/${id.inv3}/pdf`)).statusCode).toBe(200);
    expect((await rec.req('POST', `/payments/${id.pay1}/void`, { reason: 'Se registró dos veces' })).status).toBe(200);
    // una factura timbrada no se edita ni se borra
    await expect(owner((c2) => c2.query(`UPDATE invoices SET total = 1 WHERE id = $1`, [id.inv2]))).rejects.toThrow(/no se modifica/);
    await expect(owner((c2) => c2.query(`DELETE FROM invoices WHERE id = $1`, [id.inv2]))).rejects.toThrow(/no se borra/);
  });
});

describe('factura global', () => {
  it('al cierre del mes se factura lo que nadie pidió facturar; Recepción también puede', async () => {
    // Pagos del mes pasado (la prueba los inserta con fecha atrás).
    await owner((c) => c.query(
      `INSERT INTO payments (clinic_id, patient_id, folio, amount, method, received_by, received_at)
       SELECT p.clinic_id, p.id, f.folio, f.amount, f.method::payment_method, u.id, date_trunc('month', now()) - interval '10 days'
         FROM patients p, users u, (VALUES ('REC-T-1', 580, 'TARJETA_DEBITO'), ('REC-T-2', 300, 'EFECTIVO_NO')) AS f(folio, amount, method)
        WHERE p.id = $1 AND u.email = 'rec@c.mx' AND f.method <> 'EFECTIVO_NO'`, [id.p]));
    const q = `/invoices/global?year=${lastMonth.year}&month=${lastMonth.month}`;
    expect((await ana.req('GET', q)).status).toBe(403);
    const pv = await rec.req('GET', q);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body).toMatchObject({ closed: true, existing: null, total: 580 });
    expect(pv.body.payments.map((x: any) => x.folio)).toEqual(['REC-T-1']);

    const now = new Date();
    const cur = await t.director.req('POST', '/invoices/global', { year: now.getFullYear(), month: now.getMonth() + 1 });
    expect(cur.status).toBe(409);
    expect(cur.body.message).toMatch(/mes ya terminó/);
    expect((await ana.req('POST', '/invoices/global', lastMonth)).status).toBe(403);
    const g = await rec.req('POST', '/invoices/global', lastMonth);
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ folio: `G-${new Date().getFullYear()}-00001`, total: 580, payments: 1 });
    const xml = await xmlOf(g.body.id);
    expect(xml).toContain('Rfc="XAXX010101000" Nombre="PUBLICO EN GENERAL" DomicilioFiscalReceptor="06700" RegimenFiscalReceptor="616" UsoCFDI="S01"');
    expect(xml).toContain(`Periodicidad="04" Meses="${String(lastMonth.month).padStart(2, '0')}" Año="${lastMonth.year}"`);
    expect(xml).toMatch(/ClaveProdServ="01010101" NoIdentificacion="REC-T-1"[^>]*ClaveUnidad="ACT"[^>]*Descripcion="Venta"/);
    expect(xml).toContain('FormaPago="28"');
    // ya no se repite
    expect((await t.director.req('POST', '/invoices/global', lastMonth)).status).toBe(409);
    expect((await rec.req('GET', '/invoices')).body.map((x: any) => x.kind)).toContain('GLOBAL');
    id.global = g.body.id;
  });

  it('si la global se queda sin pagos al sustituirla, se pide cancelarla', async () => {
    // El único pago de la global se marca en una factura a nombre de alguien (lo hace la prueba directo en la base).
    await owner(async (c) => {
      const pid = (await c.query(`SELECT id FROM payments WHERE folio = 'REC-T-1'`)).rows[0].id;
      const g = (await c.query(`SELECT * FROM invoices WHERE id = $1`, [id.global])).rows[0];
      const inv = (await c.query(
        `INSERT INTO invoices (clinic_id, kind, patient_id, tax_profile_id, series, folio, uuid, issued_at, stamped_at, seal_tail, emitter, receiver,
            payment_form, subtotal, iva, total, xml, simulated, issued_by, status, via)
         VALUES ($1, 'PACIENTE', $2, $3, 'A', 'T-1', gen_random_uuid(), now(), now(), 'x', $4, $5, '28', 500, 80, 580, '<x/>', true, $6, 'VIGENTE', 'PAC')
         RETURNING id`, [g.clinic_id, id.p, id.prof, g.emitter, g.receiver, g.issued_by])).rows[0].id;
      await c.query(`INSERT INTO invoice_items (clinic_id, invoice_id, payment_id, position, product_key, unit_key, description, quantity, unit_price,
                       subtotal, tax, iva, total) VALUES ($1, $2, $3, 1, '85121608', 'E48', 'Sesión', 1, 500, 500, 'IVA16', 80, 580)`, [g.clinic_id, inv, pid]);
    });
    const l = (await rec.req('GET', '/invoices')).body.find((x: any) => x.id === id.global);
    expect(l.needs_adjust).toBe(true);
    const r = await rec.req('POST', `/invoices/${id.global}/replace`, {});
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/cancélala/);
  });
});
