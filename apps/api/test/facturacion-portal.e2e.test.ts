// Facturación en modo portal (el de uso normal): el sistema prepara la solicitud, Recepción la emite en el
// portal del SAT y registra aquí el XML que le entregó el SAT. Las pruebas fabrican ese XML.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestApp } from './harness';
import { localToDate, parseSatCfdi } from '../src/invoicing/sat-xml';

let t: Awaited<ReturnType<typeof startTestApp>>;
let rec: Client, ana: Client;
const id: Record<string, string> = {};
const owner = async <T>(fn: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: t.ownerUrl });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
};
const year = new Date().getFullYear();
const lastMonth = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return { year: d.getFullYear(), month: d.getMonth() + 1 }; })();

/** XML como el que descarga el portal del SAT (lo esencial para registrarlo). */
function satXml(o: { receptor?: string; nombre?: string; total: number; serie?: string; folio?: string; uuid?: string; emisor?: string;
  global?: { mes: number; anio: number }; sustituye?: string; timbrado?: boolean }) {
  const uuid = (o.uuid ?? randomUUID()).toUpperCase();
  const sub = (o.total / 1.16).toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital" Version="4.0"
  ${o.serie ? `Serie="${o.serie}" Folio="${o.folio}"` : ''} Fecha="2026-12-01T10:15:00" Sello="AAAAselloCFDdelemisorXYZ12345678" FormaPago="03"
  NoCertificado="30001000000500003416" SubTotal="${sub}" Moneda="MXN" Total="${o.total.toFixed(2)}" TipoDeComprobante="I" Exportacion="01"
  MetodoPago="PUE" LugarExpedicion="06700">
  ${o.global ? `<cfdi:InformacionGlobal Periodicidad="04" Meses="${String(o.global.mes).padStart(2, '0')}" Año="${o.global.anio}"/>` : ''}
  ${o.sustituye ? `<cfdi:CfdiRelacionados TipoRelacion="04"><cfdi:CfdiRelacionado UUID="${o.sustituye.toUpperCase()}"/></cfdi:CfdiRelacionados>` : ''}
  <cfdi:Emisor Rfc="${o.emisor ?? 'CZA200101AB1'}" Nombre="CLINICA ZANSHIN" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${o.receptor ?? 'RUCA900315AB1'}" Nombre="${o.nombre ?? 'CARLA RUIZ CASTRO'}" DomicilioFiscalReceptor="06700"
    RegimenFiscalReceptor="605" UsoCFDI="D01"/>
  <cfdi:Conceptos><cfdi:Concepto ClaveProdServ="85121608" Cantidad="1" ClaveUnidad="E48" Descripcion="Psicoterapia &amp; seguimiento"
    ValorUnitario="${sub}" Importe="${sub}" ObjetoImp="02"/></cfdi:Conceptos>
  <cfdi:Complemento>${o.timbrado === false ? '' : `<tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-12-01T10:15:30"
    RfcProvCertif="SAT970701NN3" SelloCFD="AAAAselloCFDdelemisorXYZ12345678" NoCertificadoSAT="00001000000505142236" SelloSAT="zzz"/>`}</cfdi:Complemento>
</cfdi:Comprobante>`;
}

const attended = async (svc: string, daysAgo: number) => {
  const a = await owner((c) => c.query(
    `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
     SELECT clinic_id, $1, $2, $3, tstzrange(date_trunc('hour', now()) - make_interval(days => $4::int),
                                             date_trunc('hour', now()) - make_interval(days => $4::int) + interval '1 hour'), 'EN_LINEA'
       FROM patients WHERE id = $1 RETURNING id`, [id.p, id.ana, svc, daysAgo]).then((r) => r.rows[0].id as string));
  expect((await ana.req('POST', `/appointments/${a}/status`, { status: 'ASISTIO' })).status).toBe(201);
};
const pay = async (amount: number) => {
  const r = await rec.req('POST', `/patients/${id.p}/payments`, { amount, method: 'TRANSFERENCIA' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
};
const list = async () => (await rec.req('GET', '/invoices')).body as any[];
const register = (invoiceId: string, xml: string, extra: Record<string, unknown> = {}) =>
  rec.req('POST', `/invoices/${invoiceId}/register`, { xml, ...extra });

beforeAll(async () => {
  t = await startTestApp('clinica_fact_portal_e2e');
  ({ client: rec } = await t.createUser({ email: 'rec@c.mx', fullName: 'Rocío Recepción', roles: ['RECEPCION'] }));
  ({ id: id.ana, client: ana } = await t.createUser({ email: 'ana@c.mx', fullName: 'Ana López', roles: ['PSICOLOGIA'],
    professionalProfile: { discipline: 'PSICOLOGIA', displayName: 'Psic. Ana López', professionalLicense: '12345678' } }));
  id.p = (await rec.req('POST', '/patients', { firstName: 'Carla', lastName: 'Ruiz', birthDate: '1990-03-15', sex: 'F', assignTo: [id.ana] })).body.id;
  id.svc = (await t.director.req('POST', '/service-types', { name: 'Psicoterapia', discipline: 'PSICOLOGIA', durationMinutes: 60, priceMxn: 1160,
    satProductKey: '85121608', tax: 'IVA16' })).body.id;
  expect((await t.director.req('PUT', '/invoicing/settings', { legalName: 'Clínica Zanshin', rfc: 'CZA200101AB1', taxRegime: '601', taxZip: '06700',
    invoiceSeries: 'A', globalSeries: 'G', defaultProductKey: '85121800', defaultTax: 'IVA16' })).status).toBe(200);
  id.prof = (await rec.req('POST', `/patients/${id.p}/tax-profiles`, { rfc: 'RUCA900315AB1', legalName: 'Carla Ruiz Castro', taxRegime: '605',
    zip: '06700', cfdiUse: 'D01', email: 'carla@correo.mx' })).body.id;
});
afterAll(async () => { await t?.stop(); });

describe('lectura del XML del SAT', () => {
  it('lee los datos del comprobante y del timbre', () => {
    const x = parseSatCfdi(satXml({ total: 1160, serie: 'A', folio: '1', uuid: 'ABCDEF01-2345-4789-8abc-def012345678', global: { mes: 3, anio: 2026 } }));
    expect(x).toMatchObject({ version: '4.0', serie: 'A', folio: '1', total: 1160, subTotal: 1000, emisorRfc: 'CZA200101AB1', tipo: 'I',
      receptorRfc: 'RUCA900315AB1', uuid: 'abcdef01-2345-4789-8abc-def012345678', noCertificadoSat: '00001000000505142236',
      global: { periodicidad: '04', meses: '03', anio: '2026' } });
    expect(() => parseSatCfdi(satXml({ total: 1, timbrado: false }))).toThrow(/no está timbrado/);
    expect(() => parseSatCfdi('<html>hola</html>')).toThrow(/no es un CFDI/);
    // Hora del centro de México (UTC-6 sin horario de verano)
    expect(localToDate('2026-07-01T10:00:00', 'America/Mexico_City').toISOString()).toBe('2026-07-01T16:00:00.000Z');
  });
});

describe('factura a nombre del paciente por el portal', () => {
  it('prepara la solicitud con todo lo que se captura en el portal y reserva el pago', async () => {
    expect((await rec.req('GET', '/invoicing/settings')).body.mode).toBe('portal');
    await attended(id.svc, 3);
    id.pay1 = await pay(1160);
    const r = await rec.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'POR_EMITIR', uuid: null, folio: `A-${year}-00001`, total: 1160, emailed: false, globalToAdjust: null });
    id.inv1 = r.body.id;
    const d = await rec.req('GET', `/invoices/${id.inv1}`);
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body).toMatchObject({ status: 'POR_EMITIR', series: 'A', paymentFormLabel: '03 - Transferencia electrónica de fondos',
      receiver: { rfc: 'RUCA900315AB1', name: 'CARLA RUIZ CASTRO', regime: '605', zip: '06700', use: 'D01' },
      portal: { metodoPago: 'PUE - Pago en una sola exhibición', usoCfdi: expect.stringMatching(/^D01 - Honorarios médicos/), relacion: null } });
    expect(d.body.items).toEqual([expect.objectContaining({ product_key: '85121608', unit_key: 'E48', subtotal: 1000, iva: 160, total: 1160, tax: 'IVA16' })]);
    // aún no hay archivos ni correo
    expect((await rec.raw('GET', `/invoices/${id.inv1}/xml`)).statusCode).toBe(409);
    expect((await rec.raw('GET', `/invoices/${id.inv1}/pdf`)).statusCode).toBe(409);
    expect((await rec.req('POST', `/invoices/${id.inv1}/email`, {})).status).toBe(409);
    // el pago queda apartado
    const again = await rec.req('POST', `/payments/${id.pay1}/invoice`, { taxProfileId: id.prof });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/por emitir/);
    expect((await rec.req('GET', '/invoices/pending-work')).body.porEmitir).toBe(1);
    expect((await ana.req('GET', `/invoices/${id.inv1}`)).status).toBe(403);
  });

  it('solo registra el XML si corresponde a la solicitud', async () => {
    const bad = async (o: Parameters<typeof satXml>[0], re: RegExp) => {
      const r = await register(id.inv1, satXml(o));
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.message).toMatch(re);
    };
    await bad({ total: 1160, receptor: 'XAXX010101000' }, /receptor \(XAXX010101000\)/);
    await bad({ total: 1100 }, /total/);
    await bad({ total: 1160, emisor: 'OTR010101AB1' }, /emisor/);
    await bad({ total: 1160, serie: 'A', folio: `${year}-00099` }, /Serie y folio/);
    await bad({ total: 1160, timbrado: false }, /no está timbrado/);
    expect((await register(id.inv1, 'x'.repeat(300))).status).toBe(400);

    id.uuid1 = randomUUID();
    const pdf = Buffer.from('%PDF-1.4 representación impresa del SAT').toString('base64');
    const ok = await register(id.inv1, satXml({ total: 1160, serie: 'A', folio: `${year}-00001`, uuid: id.uuid1 }), { pdfBase64: pdf, sendEmail: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ uuid: id.uuid1, emailed: true });
    const row = (await list()).find((x) => x.id === id.inv1);
    expect(row).toMatchObject({ status: 'VIGENTE', uuid: id.uuid1, via: 'PORTAL_SAT', simulated: false });
    expect((await rec.raw('GET', `/invoices/${id.inv1}/xml`)).body).toContain(id.uuid1.toUpperCase());
    const p = await rec.raw('GET', `/invoices/${id.inv1}/pdf`);
    expect(p.body).toContain('representación impresa del SAT');     // el PDF del SAT, no uno generado
    expect((await register(id.inv1, satXml({ total: 1160 }))).status).toBe(409);
    // el mismo folio fiscal no se registra dos veces
    await attended(id.svc, 4);
    const pay2 = await pay(1160);
    id.inv2 = (await rec.req('POST', `/payments/${pay2}/invoice`, { taxProfileId: id.prof })).body.id;
    const dup = await register(id.inv2, satXml({ total: 1160, uuid: id.uuid1 }));
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/folio fiscal ya está registrado/);
  });

  it('una solicitud que no se emitió se descarta y libera el pago', async () => {
    expect((await rec.req('POST', `/invoices/${id.inv2}/cancel`, { motive: '02', reason: 'No procede' })).status).toBe(409);
    const d = await rec.req('POST', `/invoices/${id.inv2}/discard`, { reason: 'El paciente ya no la quiere' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const pays = (await rec.req('GET', `/patients/${id.p}/invoicing`)).body.payments;
    expect(pays.filter((x: any) => x.invoiceable)).toHaveLength(1);
    expect((await rec.req('POST', `/invoices/${id.inv2}/discard`, { reason: 'Otra vez' })).status).toBe(409);
    await expect(owner((c) => c.query(`UPDATE invoices SET total = 1 WHERE id = $1`, [id.inv2]))).rejects.toThrow(/descartada no se modifica/);
    await expect(owner((c) => c.query(`UPDATE invoices SET total = 1 WHERE id = $1`, [id.inv1]))).rejects.toThrow(/no se modifica/);
  });

  it('corregir datos: se prepara la sustituta, se registra con la relación 04 y luego se registra la cancelación de la anterior', async () => {
    const co = await rec.req('POST', `/patients/${id.p}/tax-profiles`, { rfc: 'EMP010101AB1', legalName: 'Empresa Ejemplo', taxRegime: '601',
      zip: '01000', cfdiUse: 'G03' });
    expect((await rec.req('POST', `/invoices/${id.inv1}/replace`, {})).status).toBe(400);   // faltan los datos fiscales
    const r = await rec.req('POST', `/invoices/${id.inv1}/replace`, { taxProfileId: co.body.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ status: 'POR_EMITIR', oldStatus: 'VIGENTE' });
    id.inv3 = r.body.id;
    const d = (await rec.req('GET', `/invoices/${id.inv3}`)).body;
    expect(d.portal.relacion).toEqual({ tipo: '04 - Sustitución de los CFDI previos', uuid: id.uuid1.toUpperCase() });
    // la anterior no se cancela mientras la sustituta no exista en el SAT
    const early = await rec.req('POST', `/invoices/${id.inv1}/cancel`, { reason: 'Datos del receptor incorrectos' });
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/Primero emite y registra/);
    const noRel = await register(id.inv3, satXml({ total: 1160, receptor: 'EMP010101AB1', nombre: 'EMPRESA EJEMPLO' }));
    expect(noRel.body.message).toMatch(/tipo 04/);
    const ok = await register(id.inv3, satXml({ total: 1160, receptor: 'EMP010101AB1', nombre: 'EMPRESA EJEMPLO', sustituye: id.uuid1 }));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.cancelOld).toBe(id.inv1);
    expect((await list()).find((x) => x.id === id.inv1)).toMatchObject({ pending_cancel: true, replaced_by_folio: `A-${year}-00003` });
    expect((await rec.req('GET', '/invoices/pending-work')).body.porCancelar).toBe(1);
    // el receptor debe aceptar: queda en proceso y luego se confirma
    const c = await rec.req('POST', `/invoices/${id.inv1}/cancel`, { reason: 'Datos del receptor incorrectos', pending: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body.status).toBe('CANCELACION_PENDIENTE');
    expect((await rec.req('POST', `/invoices/${id.inv1}/refresh`)).body.status).toBe('CANCELADA');
    expect((await list()).find((x) => x.id === id.inv1)).toMatchObject({ status: 'CANCELADA', cancel_motive: '01' });
  });
});

describe('factura global por el portal', () => {
  it('Recepción prepara la global del mes pasado; un pago de la global se puede facturar después a nombre del paciente', async () => {
    // Dos pagos del mes pasado, aplicados a cargos.
    await rec.req('POST', `/patients/${id.p}/charges`, { description: 'Sesión de seguimiento', amount: 580 });
    await rec.req('POST', `/patients/${id.p}/charges`, { description: 'Sesión breve', amount: 300 });
    await owner(async (c) => {
      await c.query(
        `INSERT INTO payments (clinic_id, patient_id, folio, amount, method, received_by, received_at)
         SELECT p.clinic_id, p.id, f.folio, f.amount, 'TRANSFERENCIA', u.id, date_trunc('month', now()) - interval '10 days'
           FROM patients p, users u, (VALUES ('REC-G-1', 580), ('REC-G-2', 300)) AS f(folio, amount)
          WHERE p.id = $1 AND u.email = 'rec@c.mx'`, [id.p]);
      await c.query(`SELECT billing_apply_credit($1)`, [id.p]);
    });
    const pw = (await rec.req('GET', '/invoices/pending-work')).body;
    expect(pw.global).toMatchObject({ ...lastMonth, status: null, unbilledPayments: 2 });
    expect(new Date(pw.global.deadline).getTime()).toBeGreaterThan(Date.now() - 40 * 86400_000);
    const g = await rec.req('POST', '/invoices/global', lastMonth);
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    expect(g.body).toMatchObject({ status: 'POR_EMITIR', total: 880, payments: 2, folio: `G-${year}-00001` });
    id.g1 = g.body.id;
    const d = (await rec.req('GET', `/invoices/${id.g1}`)).body;
    expect(d.portal.global).toEqual({ periodicidad: '04 - Mensual', meses: String(lastMonth.month).padStart(2, '0'), anio: lastMonth.year });
    expect(d.items.map((i: any) => i.ident)).toEqual(['REC-G-1', 'REC-G-2']);
    const noGlobal = await register(id.g1, satXml({ total: 880, receptor: 'XAXX010101000', nombre: 'PUBLICO EN GENERAL' }));
    expect(noGlobal.body.message).toMatch(/información global/);
    id.gUuid = randomUUID();
    expect((await register(id.g1, satXml({ total: 880, receptor: 'XAXX010101000', nombre: 'PUBLICO EN GENERAL', uuid: id.gUuid,
      global: { mes: lastMonth.month, anio: lastMonth.year } }))).status).toBe(200);
    expect((await rec.req('GET', '/invoices/pending-work')).body.global).toMatchObject({ status: 'VIGENTE', unbilledPayments: 0 });

    // El paciente pide después factura de REC-G-1: se permite y avisa que hay que ajustar la global.
    const pid = await owner((c) => c.query(`SELECT id FROM payments WHERE folio = 'REC-G-1'`).then((r) => r.rows[0].id));
    const inv = (await rec.req('GET', `/patients/${id.p}/invoicing`)).body.payments.find((x: any) => x.id === pid);
    expect(inv).toMatchObject({ invoiceable: true, inGlobal: `G-${year}-00001` });
    const n = await rec.req('POST', `/payments/${pid}/invoice`, { taxProfileId: id.prof });
    expect(n.status, JSON.stringify(n.body)).toBe(201);
    expect(n.body.globalToAdjust).toBe(`G-${year}-00001`);
    expect((await list()).find((x) => x.id === id.g1).needs_adjust).toBe(true);
    expect((await rec.req('GET', '/invoices/pending-work')).body.porAjustar).toBe(1);
  });

  it('la global se sustituye por otra sin ese pago; descartar la sustituta deja la anterior como estaba', async () => {
    const r1 = await rec.req('POST', `/invoices/${id.g1}/replace`, {});
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect((await rec.req('POST', `/invoices/${r1.body.id}/discard`, { reason: 'Me equivoqué de mes' })).status).toBe(200);
    expect((await list()).find((x) => x.id === id.g1)).toMatchObject({ replaced_by_id: null, needs_adjust: true });

    const r = await rec.req('POST', `/invoices/${id.g1}/replace`, {});
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const d = (await rec.req('GET', `/invoices/${r.body.id}`)).body;
    expect(d.items.map((i: any) => i.ident)).toEqual(['REC-G-2']);
    expect(d.total).toBe(300);
    expect(d.portal.relacion.uuid).toBe(id.gUuid.toUpperCase());
    expect((await register(r.body.id, satXml({ total: 300, receptor: 'XAXX010101000', nombre: 'PUBLICO EN GENERAL', sustituye: id.gUuid,
      global: { mes: lastMonth.month, anio: lastMonth.year } }))).status).toBe(200);
    const c = await rec.req('POST', `/invoices/${id.g1}/cancel`, { reason: 'Se facturó un pago a nombre del paciente' });
    expect(c.body.status).toBe('CANCELADA');
    const rows = await list();
    expect(rows.find((x) => x.id === id.g1)).toMatchObject({ status: 'CANCELADA', cancel_motive: '01', needs_adjust: false });
    expect(rows.find((x) => x.id === r.body.id)).toMatchObject({ status: 'VIGENTE', needs_adjust: false });
  });
});

describe('multa por inasistencia', () => {
  it('con 150 % se cobra la sesión más 50 % de multa', async () => {
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 201 })).status).toBe(400);
    expect((await t.director.req('PUT', '/billing/settings', { noShowFeePct: 150 })).status).toBe(200);
    const a = await owner((c) => c.query(
      `INSERT INTO appointments (clinic_id, patient_id, professional_id, service_type_id, period, modality)
       SELECT clinic_id, $1, $2, $3, tstzrange(date_trunc('hour', now()) - interval '9 days', date_trunc('hour', now()) - interval '9 days' + interval '1 hour'),
              'EN_LINEA' FROM patients WHERE id = $1 RETURNING id`, [id.p, id.ana, id.svc]).then((r) => r.rows[0].id));
    expect((await ana.req('POST', `/appointments/${a}/status`, { status: 'NO_ASISTIO' })).status).toBe(201);
    const ch = await owner((c) => c.query(`SELECT amount, description FROM charges WHERE appointment_id = $1`, [a]).then((r) => r.rows[0]));
    expect(Number(ch.amount)).toBe(1740);
    expect(ch.description).toBe('Inasistencia: Psicoterapia (sesión + 50 % de multa)');
  });
});
