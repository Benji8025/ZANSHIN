import { ClinicHeader, cancelledStamp, fmt, footer, header, INK, LINE, M, MUTED, newDoc, pairs, rule, toBuffer } from '../psychiatry/pdf';

export const METHOD_LABEL: Record<string, string> = {
  EFECTIVO: 'Efectivo', TRANSFERENCIA: 'Transferencia', TARJETA_DEBITO: 'Tarjeta de débito',
  TARJETA_CREDITO: 'Tarjeta de crédito', OTRO: 'Otro',
};

export interface ReceiptDoc {
  clinic: ClinicHeader; folio: string; receivedAt: string; patient: string; payer?: string;
  amount: number; method: string; reference?: string; receivedBy: string;
  applied: { description: string; date: string; amount: number }[];
  voided?: { at: string; reason: string };
}

const UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece',
  'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés',
  'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos',
  'ochocientos', 'novecientos'];

function under1000(n: number): string {
  if (n === 0) return '';
  if (n === 100) return 'cien';
  const h = Math.floor(n / 100), r = n % 100;
  const rest = r < 30 ? UNITS[r] : TENS[Math.floor(r / 10)] + (r % 10 ? ` y ${UNITS[r % 10]}` : '');
  return [HUNDREDS[h], rest].filter(Boolean).join(' ');
}

/** 1234.5 → «Mil doscientos treinta y cuatro pesos 50/100 M.N.» (la forma usual en recibos mexicanos). */
export function amountInWords(amount: number): string {
  const cents = Math.round(amount * 100);
  const int = Math.floor(cents / 100), c = cents % 100;
  const millions = Math.floor(int / 1_000_000), thousands = Math.floor((int % 1_000_000) / 1000), rest = int % 1000;
  // Ante sustantivo (mil, millones, pesos) «uno» se apocopa: «un», «veintiún», «treinta y un».
  const apocope = (w: string) => w.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');
  const parts: string[] = [];
  if (millions) parts.push(millions === 1 ? 'un millón' : `${apocope(under1000(millions))} millones`);
  if (thousands) parts.push(thousands === 1 ? 'mil' : `${apocope(under1000(thousands))} mil`);
  if (rest) parts.push(under1000(rest));
  const words = apocope(parts.join(' ')) || 'cero';
  const peso = int === 1 ? 'peso' : (millions && !thousands && !rest ? 'de pesos' : 'pesos');
  const text = `${words} ${peso} ${String(c).padStart(2, '0')}/100 M.N.`;
  return text[0].toUpperCase() + text.slice(1);
}

const money = (v: number) => `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function receiptPdf(r: ReceiptDoc, tz: string) {
  const doc = newDoc(`Recibo ${r.folio}`);
  header(doc, r.clinic, 'RECIBO DE PAGO', r.folio, fmt(r.receivedAt, tz, true));
  const w = doc.page.width - 2 * M;
  pairs(doc, [['Paciente', r.patient], ['Pagó', r.payer]]);
  pairs(doc, [['Forma de pago', METHOD_LABEL[r.method] ?? r.method], ['Referencia', r.reference], ['Recibió', r.receivedBy]]);
  rule(doc);

  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Importe recibido', M, doc.y, { width: w });
  doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text(money(r.amount), { width: w });
  doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(`(${amountInWords(r.amount)})`, { width: w });
  doc.moveDown(0.8);

  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Aplicado a', M, doc.y, { width: w });
  doc.moveDown(0.3);
  const colAmount = 90, colDate = 70;
  const row = (d: string, desc: string, amt: string, bold = false) => {
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(INK);
    const descW = w - colDate - colAmount - 8;
    const h = Math.max(doc.heightOfString(d || ' ', { width: colDate }), doc.heightOfString(desc, { width: descW }));
    doc.text(d, M, y, { width: colDate });
    doc.text(desc, M + colDate, y, { width: descW });
    doc.text(amt, M + w - colAmount, y, { width: colAmount, align: 'right' });
    doc.y = y + h + 3;
    doc.moveTo(M, doc.y - 1).lineTo(M + w, doc.y - 1).lineWidth(0.4).strokeColor(LINE).stroke();
    doc.y += 2;
  };
  const short = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  if (r.applied.length) {
    for (const a of r.applied) row(short(a.date), a.description, money(a.amount));
  }
  const appliedTotal = r.applied.reduce((s, a) => s + a.amount, 0);
  const credit = Math.round((r.amount - appliedTotal) * 100) / 100;
  if (credit > 0) row('', 'Saldo a favor del paciente', money(credit));
  doc.x = M;
  doc.moveDown(1.2);
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(
    'Este recibo ampara el pago descrito. No es un comprobante fiscal digital (CFDI); si requiere factura, solicítela en recepción.',
    M, doc.y, { width: w });

  if (r.voided) cancelledStamp(doc, 'ANULADO', `Pago anulado el ${fmt(r.voided.at, tz, true)}: ${r.voided.reason}`);
  footer(doc, `Recibo ${r.folio}`);
  return toBuffer(doc);
}
