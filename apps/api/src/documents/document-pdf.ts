import QRCode from 'qrcode';
import {
  ACCENT, cancelledStamp, ClinicHeader, footer, header, INK, M, MUTED, newDoc, pairs, Prescriber, prescriberBlock, rule, toBuffer,
} from '../psychiatry/pdf';

/** Documento de texto con encabezado de la clínica: informe, carta o consentimiento. */
export interface DocumentSpec {
  clinic: ClinicHeader;
  kindLabel: string;                 // «CARTA», «INFORME DE EVALUACIÓN», «CONSENTIMIENTO»
  folio: string;
  folioPrefix?: string;             // por omisión «Folio »
  dateText: string;
  title: string;
  author?: Prescriber;               // bloque del profesional bajo el encabezado
  fields?: [string, string | undefined][];
  addressee?: string;
  sections: { heading?: string; text: string }[];
  /** Firma: profesional (línea y cédula) o firmante con imagen digitalizada. */
  signature:
    | { kind: 'PROFESIONAL'; signer: Prescriber }
    | { kind: 'AUTOGRAFA'; name: string; caption: string; image: Buffer; witness?: string };
  verifyUrl?: string;
  footerText: string;
  cancelled?: { label: string; detail: string };
}

export async function documentPdf(s: DocumentSpec) {
  const doc = newDoc(`${s.title} ${s.folio}`);
  const w = doc.page.width - 2 * M;
  header(doc, s.clinic, s.kindLabel, s.folio, s.dateText, s.folioPrefix);
  if (s.author) { prescriberBlock(doc, s.author); rule(doc); }
  if (s.fields?.length) { pairs(doc, s.fields); rule(doc); }
  doc.on('pageAdded', () => {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text(`${s.title} · ${s.folio} · continuación`, M, M, { width: w });
    doc.x = M; doc.y = doc.y + 10;
  });

  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(s.title, M, doc.y + 4, { width: w, align: s.addressee ? 'center' : 'left' });
  doc.moveDown(0.8);
  if (s.addressee) {
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text(s.addressee.toUpperCase(), { width: w });
    doc.font('Helvetica').text('P R E S E N T E', { width: w });
    doc.moveDown(0.8);
  }
  for (const sec of s.sections) {
    if (!sec.text.trim()) continue;
    if (sec.heading) doc.font('Helvetica-Bold').fontSize(10).fillColor(ACCENT).text(sec.heading, { width: w });
    // Párrafos separados por línea en blanco: un solo espacio entre ellos, no doble
    for (const para of sec.text.trim().split(/\n\s*\n/)) {
      doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(para.trim(), { width: w, align: 'justify', paragraphGap: 3, lineGap: 1.5 });
      doc.moveDown(0.4);
    }
    doc.moveDown(0.6);
  }

  // Firma al final (en una hoja nueva si no cabe)
  const blockH = 130;
  if (doc.y > doc.page.height - M - blockH) doc.addPage();
  const top = Math.max(doc.y + 20, doc.page.height - M - blockH);
  const sigW = 240;
  const sig = s.signature;
  if (sig.kind === 'AUTOGRAFA') {
    doc.image(sig.image, M + 20, top, { fit: [sigW - 40, 60], align: 'center', valign: 'bottom' });
  }
  doc.moveTo(M, top + 64).lineTo(M + sigW, top + 64).lineWidth(0.7).strokeColor(INK).stroke();
  if (sig.kind === 'PROFESIONAL') {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(sig.signer.name, M, top + 70, { width: sigW, align: 'center' });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED);
    if (sig.signer.specialty) doc.text(sig.signer.specialty, { width: sigW, align: 'center' });
    doc.text(`Céd. prof. ${sig.signer.license}`, { width: sigW, align: 'center' });
  } else {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(sig.name, M, top + 70, { width: sigW, align: 'center' });
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(sig.caption, { width: sigW, align: 'center' });
    if (sig.witness) doc.text(sig.witness, { width: sigW, align: 'center' });
  }
  if (s.verifyUrl) {
    const qr = await QRCode.toBuffer(s.verifyUrl, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    const size = 88;
    doc.image(qr, M + w - size, top, { width: size });
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text('Verifique la autenticidad y vigencia de este documento escaneando el código.', M + w - size - 150, top + 24, { width: 140, align: 'right' });
  }
  footer(doc, s.footerText);
  if (s.cancelled) cancelledStamp(doc, s.cancelled.label, s.cancelled.detail);
  return toBuffer(doc);
}
