import { ACCENT, INK, LINE, M, MUTED, fmt, footer, header, newDoc, toBuffer } from '../psychiatry/pdf';

/** Informe del derecho de acceso: qué datos personales trata la clínica, de dónde vienen y con quién se comparten. */
export interface AccessReportData {
  clinic: { name: string; legal_name: string | null; rfc: string | null; address: string | null; phone: string | null; email: string | null; timezone: string };
  folio: string;
  requester: string;
  patient: Record<string, any>;
  appointments: { start: string; status: string; modality: string; servicio: string; profesional: string }[];
  payments: { folio: string; received_at: string; amount: string; method: string; payer_name: string | null; anulado: boolean }[];
  invoices: { folio: string; created_at: string; receiver_rfc: string; receiver_name: string; total: string; status: string }[];
  consents: { title: string; signer_name: string; signed_at: string; revoked_at: string | null }[];
  reminders: { created_at: string; channel: string; recipient_name: string; status: string }[];
}

const STATUS: Record<string, string> = { PROGRAMADA: 'Programada', CONFIRMADA: 'Confirmada', ASISTIO: 'Asistió', CANCELO: 'Canceló', NO_ASISTIO: 'No asistió' };
const METHOD: Record<string, string> = { EFECTIVO: 'Efectivo', TRANSFERENCIA: 'Transferencia', TARJETA_DEBITO: 'Tarjeta de débito', TARJETA_CREDITO: 'Tarjeta de crédito', OTRO: 'Otro' };
const CHANNEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'Correo', SMS: 'SMS', LLAMADA: 'Llamada' };
const ASSIGN: Record<string, string> = { ACTIVO: 'Activo', EN_PAUSA: 'En pausa', SEGUIMIENTO: 'Seguimiento', ALTA: 'Alta', BAJA: 'Baja' };
const money = (v: string | number) => Number(v).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export async function accessReportPdf(d: AccessReportData): Promise<Buffer> {
  const tz = d.clinic.timezone;
  const doc = newDoc(`Informe de datos personales ${d.folio}`);
  const w = doc.page.width - 2 * M;
  header(doc, { name: d.clinic.name, legalName: d.clinic.legal_name ?? undefined, rfc: d.clinic.rfc ?? undefined, address: d.clinic.address ?? undefined,
    phone: d.clinic.phone ?? undefined, email: d.clinic.email ?? undefined }, 'Informe de datos personales', d.folio, fmt(new Date().toISOString(), tz), 'Solicitud ');

  const p = d.patient;
  const name = [p.first_name, p.last_name, p.second_last_name].filter(Boolean).join(' ');
  const para = (t: string) => { doc.font('Helvetica').fontSize(9).fillColor(INK).text(t, M, doc.y, { width: w, align: 'justify' }); doc.moveDown(0.5); };
  const title = (t: string) => {
    if (doc.y > doc.page.height - M - 80) doc.addPage();
    doc.moveDown(0.4).font('Helvetica-Bold').fontSize(10.5).fillColor(ACCENT).text(t, M, doc.y, { width: w }); doc.moveDown(0.25);
  };
  const kv = (rows: [string, string | null | undefined][]) => {
    for (const [k, v] of rows) {
      if (!v) continue;
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(9).fillColor(MUTED).text(k, M, y, { width: 150 });
      doc.font('Helvetica').fillColor(INK).text(v, M + 155, y, { width: w - 155 });
      doc.y = Math.max(doc.y, y + 12);
    }
  };
  const table = (head: string[], widths: number[], rows: string[][], empty: string) => {
    if (!rows.length) { doc.font('Helvetica-Oblique').fontSize(9).fillColor(MUTED).text(empty, M, doc.y, { width: w }); doc.moveDown(0.3); return; }
    const draw = (cells: string[], bold: boolean) => {
      const heights = cells.map((c, i) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).heightOfString(c, { width: widths[i] * w - 6 }));
      const h = Math.max(...heights) + 4;
      if (doc.y + h > doc.page.height - M - 20) { doc.addPage(); if (!bold) draw(head, true); }
      const y = doc.y;
      let x = M;
      cells.forEach((c, i) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor(bold ? MUTED : INK).text(c, x + 3, y + 2, { width: widths[i] * w - 6 }); x += widths[i] * w; });
      doc.moveTo(M, y + h).lineTo(M + w, y + h).lineWidth(0.4).strokeColor(LINE).stroke();
      doc.x = M; doc.y = y + h;
    };
    draw(head, true);
    rows.forEach((r) => draw(r, false));
    doc.moveDown(0.4);
  };

  para(`Respuesta a la solicitud de acceso presentada por ${d.requester} respecto de los datos personales de ${name}. ` +
    'Este informe enumera los datos personales que la clínica trata en sus sistemas, para qué los usa y con quién los comparte.');

  title('1. Datos de identificación y contacto');
  kv([
    ['Nombre', name], ['Nombre preferido', p.preferred_name], ['Fecha de nacimiento', p.birth_date ? fmt(`${String(p.birth_date).slice(0, 10)}T12:00:00Z`, 'UTC') : null],
    ['Sexo', p.sex], ['Identidad de género', p.gender_identity], ['CURP', p.curp], ['Teléfono', p.phone], ['Correo', p.email], ['Domicilio', p.address],
    ['Contacto de emergencia', [p.emergency_contact_name, p.emergency_contact_phone].filter(Boolean).join(' · ') || null],
    ['Canal preferido', CHANNEL[p.preferred_channel] ?? p.preferred_channel], ['Mensajes automáticos', p.no_automatic_messages ? 'Desactivados (oposición)' : 'Activos'],
    ['Alta en la clínica', fmt(p.created_at, tz)], ['Notas administrativas', p.admin_notes],
  ]);

  const tutores = (p.tutores ?? []) as Record<string, any>[];
  if (tutores.length) {
    title('2. Tutores o responsables');
    table(['Nombre', 'Parentesco', 'Teléfono', 'Correo'], [0.32, 0.2, 0.2, 0.28],
      tutores.map((g) => [g.full_name, g.relationship ?? '', g.phone ?? '', g.email ?? '']), '');
  }

  title('3. Equipo tratante');
  table(['Profesional', 'Disciplina', 'Desde', 'Estado'], [0.4, 0.2, 0.2, 0.2],
    ((p.equipo_tratante ?? []) as Record<string, any>[]).map((x) => [x.profesional, x.disciplina === 'PSIQUIATRIA' ? 'Psiquiatría' : 'Psicología', x.desde ?? '', ASSIGN[x.status] ?? x.status ?? '']),
    'Sin profesionales asignados.');

  title('4. Citas');
  table(['Fecha', 'Servicio', 'Profesional', 'Modalidad', 'Estado'], [0.22, 0.24, 0.24, 0.14, 0.16],
    d.appointments.map((a) => [fmt(a.start, tz, true), a.servicio, a.profesional, a.modality === 'EN_LINEA' ? 'En línea' : 'Presencial', STATUS[a.status] ?? a.status]),
    'Sin citas registradas.');

  title('5. Pagos');
  table(['Recibo', 'Fecha', 'Importe', 'Forma de pago', 'Pagó'], [0.2, 0.2, 0.16, 0.2, 0.24],
    d.payments.map((x) => [x.folio + (x.anulado ? ' (anulado)' : ''), fmt(x.received_at, tz), money(x.amount), METHOD[x.method] ?? x.method, x.payer_name ?? 'El paciente']),
    'Sin pagos registrados.');

  title('6. Facturas (CFDI)');
  table(['Folio', 'Fecha', 'RFC', 'A nombre de', 'Total'], [0.15, 0.18, 0.2, 0.32, 0.15],
    d.invoices.map((x) => [x.folio, fmt(x.created_at, tz), x.receiver_rfc ?? '', x.receiver_name ?? '', money(x.total)]),
    'Sin facturas a nombre del paciente.');

  title('7. Consentimientos firmados');
  table(['Documento', 'Firmó', 'Fecha', 'Revocado'], [0.4, 0.26, 0.17, 0.17],
    d.consents.map((x) => [x.title, x.signer_name, fmt(x.signed_at, tz), x.revoked_at ? fmt(x.revoked_at, tz) : '—']), 'Sin consentimientos.');

  title('8. Mensajes enviados');
  table(['Fecha', 'Canal', 'Destinatario', 'Resultado'], [0.25, 0.2, 0.33, 0.22],
    d.reminders.map((x) => [fmt(x.created_at, tz, true), CHANNEL[x.channel] ?? x.channel, x.recipient_name, x.status]), 'Sin mensajes enviados.');

  title('9. Información clínica');
  para('Las notas de sesión, diagnósticos, evaluaciones, recetas y estudios forman parte del expediente clínico, que la clínica debe conservar ' +
    'al menos cinco años desde el último acto médico (NOM-004-SSA3-2012). El acceso a esa información se da mediante un resumen clínico ' +
    'elaborado por el profesional tratante y entregado por separado, en los términos de la norma.');

  title('10. Finalidades y transferencias');
  para('Finalidades: atención psicológica y psiquiátrica, agenda y recordatorios de citas, cobro y facturación, y cumplimiento de obligaciones legales. ' +
    'Se comparten datos con el SAT (facturas), con el proveedor de mensajería (WhatsApp o correo, solo nombre, teléfono o correo y datos de la cita) ' +
    'y con el servicio de videollamada (sala sin datos clínicos). No se venden ni se ceden datos a terceros con fines comerciales.');

  footer(doc, `Informe de datos personales · ${d.folio} · Documento confidencial`);
  return toBuffer(doc);
}
