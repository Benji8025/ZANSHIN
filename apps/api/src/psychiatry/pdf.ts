import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { Controlled, RxItem } from './psychiatry.schemas';

/**
 * Documentos imprimibles (receta y solicitud de estudios). Se generan siempre a partir
 * de lo guardado, así que una reimpresión es idéntica a la original.
 */

export interface ClinicHeader { name: string; legalName?: string; rfc?: string; address?: string; phone?: string; email?: string }
export interface Prescriber { name: string; license: string; specialty?: string; specialtyLicense?: string; institution?: string }
export interface PatientHeader { name: string; age?: string; sex?: string }

/** Lo que se cifra, se firma con la huella e imprime. Agregar campos exige subir `v`. */
export interface RxSnapshot {
  v: 1;
  id: string;
  folio: string;
  issuedAt: string;
  verificationCode: string;
  clinic: ClinicHeader;
  prescriber: Prescriber;
  patient: PatientHeader;
  vitals: { weightKg?: number; heightCm?: number; bloodPressure?: string };
  allergies?: string;
  diagnosis?: string;
  items: Omit<RxItem, 'addToActive'>[];
  generalInstructions?: string;
}

export const CONTROLLED_LEGEND: Record<Exclude<Controlled, 'NO'>, string> = {
  PSICOTROPICO_II_III: 'Contiene psicotrópico de los grupos II o III: se surte una sola vez y la farmacia retiene esta receta.',
  PSICOTROPICO_IV: 'Contiene psicotrópico del grupo IV: puede surtirse hasta tres veces dentro de los seis meses siguientes a su expedición.',
};

export const INK = '#0f172a', MUTED = '#475569', LINE = '#cbd5e1', ACCENT = '#0f766e', RED = '#b91c1c';
export const M = 48;

export const fmt = (iso: string, tz: string, withTime = false) => new Intl.DateTimeFormat('es-MX', {
  timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
}).format(new Date(iso));

export function toBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

export function newDoc(title: string) {
  // Fecha de creación fija: el mismo documento produce los mismos bytes.
  return new PDFDocument({ size: 'LETTER', margin: M, bufferPages: true,
    info: { Title: title, Producer: 'Expediente clínico', Creator: 'Expediente clínico', CreationDate: new Date(0) } });
}

export function header(doc: PDFKit.PDFDocument, clinic: ClinicHeader, docTitle: string, folio: string, dateText: string, folioPrefix = 'Folio ') {
  const w = doc.page.width - 2 * M;
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(clinic.name, M, M, { width: w * 0.62 });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED);
  if (clinic.legalName || clinic.rfc) doc.text([clinic.legalName, clinic.rfc && `RFC ${clinic.rfc}`].filter(Boolean).join(' · '), { width: w * 0.62 });
  if (clinic.address) doc.text(clinic.address, { width: w * 0.62 });
  const contact = [clinic.phone && `Tel. ${clinic.phone}`, clinic.email].filter(Boolean).join(' · ');
  if (contact) doc.text(contact, { width: w * 0.62 });
  const leftBottom = doc.y;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(ACCENT).text(docTitle, M + w * 0.62, M, { width: w * 0.38, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(`${folioPrefix}${folio}`, { width: w * 0.38, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(dateText, { width: w * 0.38, align: 'right' });
  const y = Math.max(leftBottom, doc.y) + 8;
  doc.moveTo(M, y).lineTo(M + w, y).lineWidth(1.2).strokeColor(ACCENT).stroke();
  doc.x = M; doc.y = y + 10;
}

export function prescriberBlock(doc: PDFKit.PDFDocument, p: Prescriber) {
  const w = doc.page.width - 2 * M;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(p.name, M, doc.y, { width: w });
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED);
  if (p.specialty) doc.text(p.specialty, { width: w });
  doc.text([`Céd. prof. ${p.license}`, p.specialtyLicense && `Céd. esp. ${p.specialtyLicense}`, p.institution].filter(Boolean).join(' · '), { width: w });
  doc.moveDown(0.6);
}

/** Fila de pares «etiqueta: valor», en línea; pasa a la siguiente si no caben. */
export function pairs(doc: PDFKit.PDFDocument, items: [string, string | undefined][]) {
  const shown = items.filter(([, v]) => v) as [string, string][];
  if (!shown.length) return;
  const right = doc.page.width - M, gap = 22, lh = 14;
  let x = M, y = doc.y;
  doc.fontSize(9.5);
  for (const [k, v] of shown) {
    const label = `${k}: `;
    const lw = doc.font('Helvetica-Bold').widthOfString(label);
    const vw = Math.min(doc.font('Helvetica').widthOfString(v), right - M - lw);
    if (x > M && x + lw + vw > right) { x = M; y += lh; }
    doc.font('Helvetica-Bold').fillColor(MUTED).text(label, x, y, { lineBreak: false });
    doc.font('Helvetica').fillColor(INK).text(v, x + lw, y, { width: right - x - lw });
    y = Math.max(y, doc.y - lh);
    x += lw + vw + gap;
  }
  doc.x = M; doc.y = y + lh;
}

export function rule(doc: PDFKit.PDFDocument) {
  const y = doc.y + 4;
  doc.moveTo(M, y).lineTo(doc.page.width - M, y).lineWidth(0.5).strokeColor(LINE).stroke();
  doc.y = y + 8;
}

export function signatureAndQr(doc: PDFKit.PDFDocument, p: Prescriber, qr: Buffer | null, verifyUrl: string | null, noun = 'esta receta') {
  const w = doc.page.width - 2 * M;
  const blockH = 110;
  if (doc.y > doc.page.height - M - blockH - 30) doc.addPage();
  const top = doc.page.height - M - blockH - 18;
  const sigW = 220;
  doc.moveTo(M, top + 60).lineTo(M + sigW, top + 60).lineWidth(0.7).strokeColor(INK).stroke();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text(p.name, M, top + 66, { width: sigW, align: 'center' });
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`Céd. prof. ${p.license}`, { width: sigW, align: 'center' });
  doc.text('Firma autógrafa', { width: sigW, align: 'center' });
  if (qr && verifyUrl) {
    const size = 92;
    doc.image(qr, M + w - size, top - 4, { width: size });
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(`Verifique la autenticidad y vigencia de ${noun} escaneando el código.`, M + w - size - 150, top + 22, { width: 140, align: 'right' });
  }
}

export function footer(doc: PDFKit.PDFDocument, text: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;   // escribir en el margen sin que pdfkit abra otra página
    doc.font('Helvetica').fontSize(6.5).fillColor(MUTED)
      .text(`${text} · Página ${i + 1} de ${range.count}`, M, doc.page.height - M + 14, { width: doc.page.width - 2 * M, align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

export function cancelledStamp(doc: PDFKit.PDFDocument, label: string, detail: string) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.save();
    doc.rotate(-30, { origin: [doc.page.width / 2, doc.page.height / 2] });
    doc.font('Helvetica-Bold').fontSize(80).fillColor(RED).fillOpacity(0.18)
      .text(label, 0, doc.page.height / 2 - 40, { width: doc.page.width, align: 'center', lineBreak: false });
    doc.restore();
    doc.fillOpacity(1).font('Helvetica-Bold').fontSize(8.5).fillColor(RED)
      .text(detail, M, M - 26, { width: doc.page.width - 2 * M, align: 'center', lineBreak: false, height: 12 });
  }
}

export async function prescriptionPdf(s: RxSnapshot, opts: { tz: string; verifyUrl: string; hash: string; cancelled?: { at: string; reason: string } }) {
  const doc = newDoc(`Receta ${s.folio}`);
  header(doc, s.clinic, 'RECETA MÉDICA', s.folio, fmt(s.issuedAt, opts.tz, true));
  prescriberBlock(doc, s.prescriber);
  rule(doc);
  pairs(doc, [['Paciente', s.patient.name], ['Edad', s.patient.age], ['Sexo', s.patient.sex]]);
  pairs(doc, [['Peso', s.vitals.weightKg ? `${s.vitals.weightKg} kg` : undefined], ['Talla', s.vitals.heightCm ? `${s.vitals.heightCm} cm` : undefined],
    ['T/A', s.vitals.bloodPressure ? `${s.vitals.bloodPressure} mmHg` : undefined]]);
  pairs(doc, [['Alergias', s.allergies ?? 'Negadas']]);
  if (s.diagnosis) pairs(doc, [['Diagnóstico', s.diagnosis]]);
  rule(doc);

  const w = doc.page.width - 2 * M;
  // Hojas siguientes: que nadie las separe de su receta.
  doc.on('pageAdded', () => {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED)
      .text(`Receta ${s.folio} · ${s.patient.name} · continuación`, M, M, { width: w });
    const y = doc.y + 4;
    doc.moveTo(M, y).lineTo(M + w, y).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.x = M; doc.y = y + 10;
  });
  doc.font('Helvetica-Bold').fontSize(13).fillColor(ACCENT).text('Rp.', M, doc.y);
  doc.moveDown(0.3);
  s.items.forEach((it, i) => {
    if (doc.y > doc.page.height - M - 190) doc.addPage();
    const name = `${i + 1}. ${it.genericName}${it.brandName ? ` (${it.brandName})` : ''} — ${it.presentation}`;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text(name, M + 8, doc.y, { width: w - 8 });
    doc.font('Helvetica').fontSize(9.5).fillColor(INK)
      .text(`${it.dose} vía ${it.route.toLowerCase()}, ${it.frequency}, durante ${it.duration}.`, M + 20, doc.y, { width: w - 20 });
    doc.fillColor(MUTED).text(`Surtir: ${it.quantity}`, { width: w - 20 });
    if (it.instructions) doc.font('Helvetica-Oblique').fillColor(INK).text(it.instructions, { width: w - 20 });
    if (it.controlled !== 'NO') {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(RED)
        .text(it.controlled === 'PSICOTROPICO_IV' ? 'PSICOTRÓPICO GRUPO IV' : 'PSICOTRÓPICO GRUPOS II–III', { width: w - 20 });
    }
    doc.moveDown(0.5);
  });

  if (s.generalInstructions) {
    doc.moveDown(0.2);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(MUTED).text('Indicaciones generales', M, doc.y, { width: w });
    doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(s.generalInstructions, { width: w });
  }
  const classes = [...new Set(s.items.map((i) => i.controlled).filter((c): c is Exclude<Controlled, 'NO'> => c !== 'NO'))];
  if (classes.length) {
    doc.moveDown(0.6);
    const y0 = doc.y;
    doc.font('Helvetica').fontSize(8).fillColor(RED);
    const text = classes.map((c) => CONTROLLED_LEGEND[c]).join('\n');
    const h = doc.heightOfString(text, { width: w - 16 }) + 10;
    doc.rect(M, y0, w, h).lineWidth(0.7).strokeColor(RED).stroke();
    doc.text(text, M + 8, y0 + 5, { width: w - 16 });
    doc.y = y0 + h + 4;
  }

  const qr = await QRCode.toBuffer(opts.verifyUrl, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
  signatureAndQr(doc, s.prescriber, qr, opts.verifyUrl);
  footer(doc, `Receta ${s.folio} · Huella ${opts.hash.slice(0, 16)}`);
  if (opts.cancelled) {
    cancelledStamp(doc, 'CANCELADA', `RECETA CANCELADA el ${fmt(opts.cancelled.at, opts.tz, true)}: ${opts.cancelled.reason}`);
  }
  return toBuffer(doc);
}

export interface StudyOrderDoc {
  folio: string; orderedAt: string; clinic: ClinicHeader; prescriber: Prescriber; patient: PatientHeader;
  kind: string; name: string; indication?: string; fasting: boolean; diagnosis?: string;
}

export async function studyOrderPdf(s: StudyOrderDoc, opts: { tz: string; cancelled?: { at: string; reason: string } }) {
  const doc = newDoc(`Solicitud ${s.folio}`);
  header(doc, s.clinic, 'SOLICITUD DE ESTUDIOS', s.folio, fmt(s.orderedAt, opts.tz, true));
  prescriberBlock(doc, s.prescriber);
  rule(doc);
  pairs(doc, [['Paciente', s.patient.name], ['Edad', s.patient.age], ['Sexo', s.patient.sex]]);
  if (s.diagnosis) pairs(doc, [['Diagnóstico', s.diagnosis]]);
  rule(doc);
  const w = doc.page.width - 2 * M;
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(MUTED).text(`Estudio (${s.kind.toLowerCase()})`, M, doc.y, { width: w });
  doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(s.name, { width: w });
  doc.moveDown(0.6);
  if (s.indication) {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(MUTED).text('Justificación clínica', { width: w });
    doc.font('Helvetica').fontSize(10).fillColor(INK).text(s.indication, { width: w });
    doc.moveDown(0.6);
  }
  if (s.fasting) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor(RED).text('Requiere ayuno. Confirme con el laboratorio las horas de ayuno y la preparación.', { width: w });
  }
  signatureAndQr(doc, s.prescriber, null, null);
  footer(doc, `Solicitud ${s.folio}`);
  if (opts.cancelled) cancelledStamp(doc, 'CANCELADA', `SOLICITUD CANCELADA el ${fmt(opts.cancelled.at, opts.tz, true)}: ${opts.cancelled.reason}`);
  return toBuffer(doc);
}

/** Edad en texto a partir de la fecha de nacimiento ("34 años", "8 meses"). */
export function ageText(birthDate: string | null, today: string): string | undefined {
  if (!birthDate) return undefined;
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let months = (ty - by) * 12 + (tm - bm) - (td < bd ? 1 : 0);
  if (months < 0) return undefined;
  return months < 24 ? `${months} ${months === 1 ? 'mes' : 'meses'}` : `${Math.floor(months / 12)} años`;
}
