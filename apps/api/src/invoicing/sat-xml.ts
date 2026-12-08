/**
 * Lectura del XML que entrega el portal del SAT («Servicio de factura electrónica»), para registrar en el
 * sistema una factura emitida allá. Solo se leen los datos que se comparan con la solicitud; no se valida
 * el sello digital (eso lo hace el SAT al timbrar y se puede comprobar en verificacfdi).
 */
export interface SatCfdi {
  version: string;
  serie: string | null;
  folio: string | null;
  fecha: string;               // hora local del emisor, sin zona: AAAA-MM-DDThh:mm:ss
  tipo: string;
  subTotal: number;
  total: number;
  emisorRfc: string;
  receptorRfc: string;
  receptorNombre: string;
  uuid: string;
  fechaTimbrado: string;
  noCertificadoSat: string | null;
  selloCfd: string;
  relacionados: { tipo: string; uuids: string[] }[];
  global: { periodicidad: string; meses: string; anio: string } | null;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e] ?? m);

function tags(xml: string, name: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  const re = new RegExp(`<(?:[\\w-]+:)?${name}\\b([^>]*?)\\/?>`, 'g');
  for (const m of xml.matchAll(re)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1].matchAll(/([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unescape(a[3] ?? a[4] ?? '');
    out.push(attrs);
  }
  return out;
}

export class SatXmlError extends Error {}

export function parseSatCfdi(raw: string): SatCfdi {
  const xml = raw.replace(/^﻿/, '');
  const [c] = tags(xml, 'Comprobante');
  if (!c) throw new SatXmlError('El archivo no es un CFDI (no tiene el nodo Comprobante)');
  const [em] = tags(xml, 'Emisor'), [re] = tags(xml, 'Receptor'), [tfd] = tags(xml, 'TimbreFiscalDigital');
  if (!em || !re) throw new SatXmlError('El CFDI no trae emisor o receptor');
  if (!tfd?.UUID) throw new SatXmlError('El XML no está timbrado (no tiene el complemento TimbreFiscalDigital): descarga el XML ya emitido del portal');
  const relacionados: SatCfdi['relacionados'] = [];
  for (const m of xml.matchAll(/<(?:[\w-]+:)?CfdiRelacionados\b([^>]*)>([\s\S]*?)<\/(?:[\w-]+:)?CfdiRelacionados>/g)) {
    const tipo = /TipoRelacion\s*=\s*"([^"]*)"/.exec(m[1])?.[1] ?? '';
    relacionados.push({ tipo, uuids: tags(m[2], 'CfdiRelacionado').map((r) => (r.UUID ?? '').toLowerCase()) });
  }
  const [g] = tags(xml, 'InformacionGlobal');
  return {
    version: c.Version ?? '', serie: c.Serie || null, folio: c.Folio || null, fecha: c.Fecha ?? '', tipo: c.TipoDeComprobante ?? '',
    subTotal: Number(c.SubTotal), total: Number(c.Total), emisorRfc: (em.Rfc ?? '').toUpperCase(), receptorRfc: (re.Rfc ?? '').toUpperCase(),
    receptorNombre: re.Nombre ?? '', uuid: tfd.UUID.toLowerCase(), fechaTimbrado: tfd.FechaTimbrado ?? '',
    noCertificadoSat: tfd.NoCertificadoSAT || null, selloCfd: tfd.SelloCFD || c.Sello || '', relacionados,
    global: g ? { periodicidad: g.Periodicidad ?? '', meses: g.Meses ?? '', anio: g['Año'] ?? '' } : null,
  };
}

/** Convierte una fecha-hora local sin zona (como las del CFDI) a un instante, en la zona de la clínica. */
export function localToDate(naive: string, tz: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(naive);
  if (!m) throw new SatXmlError(`Fecha inválida en el CFDI: ${naive}`);
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(asUtc)).map((p) => [p.type, p.value]));
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(asUtc - (shown - asUtc));
}
