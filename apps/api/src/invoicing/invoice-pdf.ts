import QRCode from 'qrcode';
import { ACCENT, INK, LINE, M, MUTED, cancelledStamp, fmt, footer, newDoc, pairs, rule, toBuffer } from '../psychiatry/pdf';
import { amountInWords } from '../billing/receipt-pdf';
import { CFDI_USES, REGIMES, satVerifyUrl } from './sat';

export interface InvoiceDoc {
  kind: 'PACIENTE' | 'GLOBAL'; series: string; folio: string; uuid: string; issuedAt: string; stampedAt: string; satCert: string | null;
  sealTail: string; simulated: boolean; paymentForm: string; clinicName: string;
  emitter: { rfc: string; name: string; regime: string; zip: string };
  receiver: { rfc: string; name: string; regime: string; zip: string; use: string };
  items: { ident: string | null; productKey: string; unitKey: string; description: string; quantity: number; unitPrice: number;
    subtotal: number; tax: string; iva: number; total: number }[];
  subtotal: number; iva: number; total: number;
  global?: { month: number; year: number };
  replaces?: string | null;
  cancelled?: { at: string; motive: string } | null;
}

const FORMS: Record<string, string> = { '01': 'Efectivo', '03': 'Transferencia electrónica de fondos', '04': 'Tarjeta de crédito', '28': 'Tarjeta de débito' };
const MOTIVES: Record<string, string> = { '01': 'sustituida por otra factura', '02': 'errores sin relación', '03': 'la operación no se llevó a cabo', '04': 'nominativa relacionada en una factura global' };
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const money = (v: number) => `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Representación impresa del CFDI 4.0. */
export async function invoicePdf(f: InvoiceDoc, tz: string) {
  const doc = newDoc(`Factura ${f.series}-${f.folio}`);
  const w = doc.page.width - 2 * M;

  // Encabezado: emisor a la izquierda, datos del comprobante a la derecha.
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(f.emitter.name, M, M, { width: w * 0.58 });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
    .text(`RFC ${f.emitter.rfc} · Régimen ${f.emitter.regime} ${REGIMES[f.emitter.regime]?.label ?? ''}`, { width: w * 0.58 })
    .text(`Lugar de expedición (C.P.): ${f.emitter.zip}`, { width: w * 0.58 });
  if (f.clinicName && f.clinicName.toUpperCase() !== f.emitter.name.toUpperCase()) doc.text(f.clinicName, { width: w * 0.58 });
  const leftBottom = doc.y;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(ACCENT).text(f.kind === 'GLOBAL' ? 'FACTURA GLOBAL' : 'FACTURA', M + w * 0.58, M, { width: w * 0.42, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(`${f.series}-${f.folio}`, { width: w * 0.42, align: 'right' });
  doc.font('Helvetica').fontSize(8).fillColor(MUTED)
    .text('CFDI 4.0 · Ingreso · Pago en una sola exhibición (PUE)', { width: w * 0.42, align: 'right' })
    .text(`Emitida: ${fmt(f.issuedAt, tz, true)}`, { width: w * 0.42, align: 'right' });
  const y = Math.max(leftBottom, doc.y) + 8;
  doc.moveTo(M, y).lineTo(M + w, y).lineWidth(1.2).strokeColor(ACCENT).stroke();
  doc.x = M; doc.y = y + 10;

  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('Receptor', M, doc.y);
  pairs(doc, [['Nombre', f.receiver.name], ['RFC', f.receiver.rfc], ['C.P.', f.receiver.zip]]);
  pairs(doc, [['Régimen', `${f.receiver.regime} ${REGIMES[f.receiver.regime]?.label ?? ''}`],
    ['Uso del CFDI', `${f.receiver.use} ${CFDI_USES[f.receiver.use]?.label ?? (f.receiver.use === 'S01' ? 'Sin efectos fiscales' : '')}`]]);
  pairs(doc, [['Forma de pago', `${f.paymentForm} ${FORMS[f.paymentForm] ?? ''}`], ['Moneda', 'MXN'],
    ['Periodo', f.global ? `Mensual, ${MONTHS[f.global.month - 1]} de ${f.global.year}` : undefined]]);
  if (f.replaces) pairs(doc, [['Sustituye al CFDI', f.replaces.toUpperCase()]]);
  rule(doc);

  // Conceptos
  const cols = [{ t: 'Clave', w: 52 }, { t: 'Descripción', w: 0 }, { t: 'Cant.', w: 34 }, { t: 'Valor unitario', w: 70 }, { t: 'IVA', w: 62 }, { t: 'Importe', w: 70 }];
  cols[1].w = w - cols.reduce((s, c) => s + c.w, 0);
  const row = (cells: string[], bold = false) => {
    const y0 = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(bold ? MUTED : INK);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c || ' ', { width: cols[i].w - 4 })));
    if (y0 + h > doc.page.height - M - 20) { doc.addPage(); return row(cells, bold); }
    let x = M;
    cells.forEach((c, i) => { doc.text(c, x, y0, { width: cols[i].w - 4, align: i >= 2 ? 'right' : 'left' }); x += cols[i].w; });
    doc.y = y0 + h + 3;
    doc.moveTo(M, doc.y - 1).lineTo(M + w, doc.y - 1).lineWidth(0.4).strokeColor(LINE).stroke();
    doc.y += 2;
  };
  row(cols.map((c) => c.t), true);
  for (const i of f.items) {
    row([`${i.productKey}\n${i.unitKey}`, `${i.description}${i.ident ? ` (${i.ident})` : ''}`, String(i.quantity), money(i.unitPrice),
      i.tax === 'EXENTO' ? 'Exento' : `16% ${money(i.iva)}`, money(i.subtotal)]);
  }
  doc.moveDown(0.5);
  const tot = (k: string, v: string, big = false) => {
    const y0 = doc.y;
    doc.font(big ? 'Helvetica-Bold' : 'Helvetica').fontSize(big ? 11 : 9).fillColor(INK);
    doc.text(k, M + w - 230, y0, { width: 140, align: 'right' });
    doc.text(v, M + w - 90, y0, { width: 90, align: 'right' });
    doc.y = y0 + (big ? 16 : 13);
  };
  tot('Subtotal', money(f.subtotal));
  if (f.iva > 0) tot('IVA trasladado 16%', money(f.iva));
  tot('Total', money(f.total), true);
  doc.font('Helvetica').fontSize(8.5).fillColor(INK).text(`(${amountInWords(f.total)})`, M, doc.y, { width: w, align: 'right' });
  doc.moveDown(1);

  // Timbre
  const verify = satVerifyUrl({ uuid: f.uuid, emitterRfc: f.emitter.rfc, receiverRfc: f.receiver.rfc, total: f.total, sealTail: f.sealTail });
  const qr = await QRCode.toBuffer(verify, { margin: 1, width: 220 });
  if (doc.y > doc.page.height - M - 120) doc.addPage();
  const top = doc.y;
  doc.image(qr, M, top, { width: 96 });
  doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text('Folio fiscal (UUID)', M + 110, top);
  doc.font('Helvetica').fontSize(8).text(f.uuid.toUpperCase());
  doc.font('Helvetica-Bold').text('Fecha de certificación');
  doc.font('Helvetica').text(fmt(f.stampedAt, tz, true));
  if (f.satCert) { doc.font('Helvetica-Bold').text('Certificado del SAT'); doc.font('Helvetica').text(f.satCert); }
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED)
    .text('Este documento es una representación impresa de un CFDI. Verifique su validez escaneando el código o en verificacfdi.facturaelectronica.sat.gob.mx.',
      M + 110, doc.y + 4, { width: w - 110 });
  doc.y = Math.max(doc.y, top + 100);

  if (f.simulated) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#b45309')
      .text('PRUEBA SIN VALIDEZ FISCAL: generada en modo simulado, no fue timbrada por un PAC.', M, doc.y + 6, { width: w, align: 'center' });
  }
  if (f.cancelled) cancelledStamp(doc, 'CANCELADA', `Cancelada ante el SAT el ${fmt(f.cancelled.at, tz, true)} (${f.cancelled.motive}: ${MOTIVES[f.cancelled.motive] ?? ''})`);
  footer(doc, `Factura ${f.series}-${f.folio} · UUID ${f.uuid.toUpperCase()}`);
  return toBuffer(doc);
}
