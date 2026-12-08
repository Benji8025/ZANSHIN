import { GLOBAL_ITEM, IVA_RATE, UNIT_SERVICE } from './sat';

export interface Party { rfc: string; name: string; regime: string; zip: string }
export interface Receiver extends Party { use: string; email?: string | null }

export interface DraftItem {
  paymentId: string; ident?: string; productKey: string; unitKey: string; unitName: string; description: string;
  quantity: number; unitPrice: number; subtotal: number; tax: 'IVA16' | 'EXENTO'; iva: number; total: number;
}

/** Lo que se manda a timbrar; el PAC lo convierte en XML sellado. */
export interface CfdiDraft {
  series: string; folio: string; issuedAt: Date; paymentForm: string;
  emitter: Party; receiver: Receiver; items: DraftItem[];
  subtotal: number; iva: number; total: number;
  global?: { periodicity: '04'; month: number; year: number };
  replaces?: string;          // UUID que sustituye (relación 04)
}

export interface Stamp { uuid: string; providerId: string | null; stampedAt: Date; satCert: string | null; sealTail: string; xml: string; simulated: boolean }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attrs = (o: Record<string, string | number | undefined | null>) =>
  Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}="${esc(String(v))}"`).join(' ');
const m2 = (n: number) => n.toFixed(2);
const m6 = (n: number) => n.toFixed(6);
/** Fecha local de la clínica sin zona, como la pide el SAT (AAAA-MM-DDThh:mm:ss). */
export const cfdiDate = (d: Date, tz: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(d).replace(' ', 'T');

/** Conceptos de la factura global: uno por pago y tasa, con las claves que exige el SAT. */
export function globalItem(paymentId: string, folio: string, amounts: { subtotal: number; iva: number; total: number }, tax: 'IVA16' | 'EXENTO'): DraftItem {
  return { paymentId, ident: folio, productKey: GLOBAL_ITEM.productKey, unitKey: GLOBAL_ITEM.unitKey, unitName: GLOBAL_ITEM.unitName,
    description: GLOBAL_ITEM.description, quantity: 1, unitPrice: amounts.subtotal, ...amounts, tax };
}

export function serviceItem(paymentId: string, productKey: string, description: string, amounts: { subtotal: number; iva: number; total: number },
  tax: 'IVA16' | 'EXENTO'): DraftItem {
  return { paymentId, productKey, unitKey: UNIT_SERVICE.key, unitName: UNIT_SERVICE.name, description, quantity: 1,
    unitPrice: amounts.subtotal, ...amounts, tax };
}

/**
 * XML CFDI 4.0. Lo usa el modo simulado (sello y timbre falsos, marcados como tales);
 * en modo real el XML lo devuelve el PAC.
 */
export function cfdiXml(d: CfdiDraft, tz: string, stamp: { uuid: string; stampedAt: Date; seal: string; satCert: string; satSeal: string }) {
  const taxed = d.items.filter((i) => i.tax === 'IVA16');
  const exempt = d.items.filter((i) => i.tax === 'EXENTO');
  const taxedBase = taxed.reduce((s, i) => s + i.subtotal, 0);
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(`<cfdi:Comprobante ${attrs({
    'xmlns:cfdi': 'http://www.sat.gob.mx/cfd/4', 'xmlns:tfd': 'http://www.sat.gob.mx/TimbreFiscalDigital',
    'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
    'xsi:schemaLocation': 'http://www.sat.gob.mx/cfd/4 http://www.sat.gob.mx/sitio_internet/cfd/4/cfdv40.xsd http://www.sat.gob.mx/TimbreFiscalDigital http://www.sat.gob.mx/sitio_internet/cfd/TimbreFiscalDigital/TimbreFiscalDigitalv11.xsd',
    Version: '4.0', Serie: d.series, Folio: d.folio, Fecha: cfdiDate(d.issuedAt, tz), Sello: stamp.seal, FormaPago: d.paymentForm,
    NoCertificado: '00000000000000000000', Certificado: 'SIMULADO', SubTotal: m2(d.subtotal), Moneda: 'MXN', Total: m2(d.total),
    TipoDeComprobante: 'I', Exportacion: '01', MetodoPago: 'PUE', LugarExpedicion: d.emitter.zip,
  })}>`);
  if (d.global) lines.push(`  <cfdi:InformacionGlobal ${attrs({ Periodicidad: d.global.periodicity, Meses: String(d.global.month).padStart(2, '0'), 'Año': d.global.year })}/>`);
  if (d.replaces) lines.push(`  <cfdi:CfdiRelacionados TipoRelacion="04"><cfdi:CfdiRelacionado UUID="${esc(d.replaces.toUpperCase())}"/></cfdi:CfdiRelacionados>`);
  lines.push(`  <cfdi:Emisor ${attrs({ Rfc: d.emitter.rfc, Nombre: d.emitter.name, RegimenFiscal: d.emitter.regime })}/>`);
  lines.push(`  <cfdi:Receptor ${attrs({ Rfc: d.receiver.rfc, Nombre: d.receiver.name, DomicilioFiscalReceptor: d.receiver.zip,
    RegimenFiscalReceptor: d.receiver.regime, UsoCFDI: d.receiver.use })}/>`);
  lines.push('  <cfdi:Conceptos>');
  for (const i of d.items) {
    lines.push(`    <cfdi:Concepto ${attrs({ ClaveProdServ: i.productKey, NoIdentificacion: i.ident, Cantidad: i.quantity, ClaveUnidad: i.unitKey,
      Unidad: i.unitName, Descripcion: i.description, ValorUnitario: m6(i.unitPrice), Importe: m6(i.subtotal), ObjetoImp: '02' })}>`);
    lines.push('      <cfdi:Impuestos><cfdi:Traslados>');
    lines.push(i.tax === 'IVA16'
      ? `        <cfdi:Traslado ${attrs({ Base: m6(i.subtotal), Impuesto: '002', TipoFactor: 'Tasa', TasaOCuota: m6(IVA_RATE), Importe: m6(i.iva) })}/>`
      : `        <cfdi:Traslado ${attrs({ Base: m6(i.subtotal), Impuesto: '002', TipoFactor: 'Exento' })}/>`);
    lines.push('      </cfdi:Traslados></cfdi:Impuestos>');
    lines.push('    </cfdi:Concepto>');
  }
  lines.push('  </cfdi:Conceptos>');
  lines.push(`  <cfdi:Impuestos ${attrs({ TotalImpuestosTrasladados: taxed.length ? m2(d.iva) : undefined })}><cfdi:Traslados>`);
  if (taxed.length) lines.push(`    <cfdi:Traslado ${attrs({ Base: m2(taxedBase), Impuesto: '002', TipoFactor: 'Tasa', TasaOCuota: m6(IVA_RATE), Importe: m2(d.iva) })}/>`);
  if (exempt.length) lines.push(`    <cfdi:Traslado ${attrs({ Base: m2(exempt.reduce((s, i) => s + i.subtotal, 0)), Impuesto: '002', TipoFactor: 'Exento' })}/>`);
  lines.push('  </cfdi:Traslados></cfdi:Impuestos>');
  lines.push(`  <cfdi:Complemento><tfd:TimbreFiscalDigital ${attrs({ Version: '1.1', UUID: stamp.uuid.toUpperCase(),
    FechaTimbrado: cfdiDate(stamp.stampedAt, tz), RfcProvCertif: 'AAA010101AAA', SelloCFD: stamp.seal, NoCertificadoSAT: stamp.satCert,
    SelloSAT: stamp.satSeal })}/></cfdi:Complemento>`);
  lines.push('</cfdi:Comprobante>');
  return lines.join('\n');
}
