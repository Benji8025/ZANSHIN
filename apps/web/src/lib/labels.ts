import { NOTE_KIND_LABEL } from '@clinica/permissions';
export const PATIENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  PENDIENTE_PRIMERA_VEZ: { label: 'Pendiente 1ª vez', tone: 'amber' },
  ACTIVO: { label: 'Activo', tone: 'green' },
  EN_PAUSA: { label: 'En pausa', tone: 'slate' },
  SEGUIMIENTO: { label: 'Seguimiento', tone: 'blue' },
  ALTA: { label: 'Alta', tone: 'violet' },
  BAJA: { label: 'Baja', tone: 'red' },
};
export const ASSIGNMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  ACTIVO: { label: 'Activo', tone: 'green' },
  EN_PAUSA: { label: 'En pausa', tone: 'slate' },
  SEGUIMIENTO: { label: 'Seguimiento', tone: 'blue' },
  ALTA: { label: 'Alta', tone: 'violet' },
  BAJA: { label: 'Baja', tone: 'red' },
};
export const APPOINTMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  PROGRAMADA: { label: 'Programada', tone: 'blue' },
  CONFIRMADA: { label: 'Confirmada', tone: 'green' },
  ASISTIO: { label: 'Asistió', tone: 'violet' },
  CANCELO: { label: 'Canceló', tone: 'red' },
  NO_ASISTIO: { label: 'No asistió', tone: 'amber' },
};
export const REMINDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  PENDIENTE: { label: 'Pendiente', tone: 'slate' },
  ENVIADO: { label: 'Enviado', tone: 'blue' },
  CONFIRMADO: { label: 'Confirmó', tone: 'green' },
  CANCELADO_POR_PACIENTE: { label: 'Canceló', tone: 'red' },
  SIN_RESPUESTA: { label: 'Sin respuesta', tone: 'amber' },
  FALLIDO: { label: 'Falló', tone: 'red' },
};
export const DISCIPLINE: Record<string, string> = { PSICOLOGIA: 'Psicología', PSIQUIATRIA: 'Psiquiatría' };
export const MODALITY: Record<string, string> = { PRESENCIAL: 'Presencial', EN_LINEA: 'En línea' };
export const ROLE: Record<string, string> = {
  DIRECCION: 'Dirección', RECEPCION: 'Recepción', PSICOLOGIA: 'Psicología', PSIQUIATRIA: 'Psiquiatría',
};
export const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
export const BLOCK_KIND: Record<string, string> = {
  DESCANSO: 'Descanso', VACACIONES: 'Vacaciones', CAPACITACION: 'Capacitación', PERSONAL: 'Personal', OTRO: 'Otro',
};
export const AUDIT_ACTION: Record<string, string> = {
  LOGIN: 'Inicio de sesión', LOGIN_FAILED: 'Intento fallido de acceso', LOGIN_PASSWORD_OK: 'Contraseña correcta (falta 2º paso)',
  LOGOUT: 'Cierre de sesión', MFA_ENROLLED: 'Activó verificación en dos pasos', MFA_FAILED: 'Código de verificación incorrecto',
  MFA_RESET: 'Restableció verificación en dos pasos', PASSWORD_CHANGED: 'Cambió su contraseña', PASSWORD_RESET: 'Restableció contraseña',
  USER_CREATED: 'Creó usuario', ROLES_CHANGED: 'Cambió roles', SESSIONS_REVOKED: 'Cerró sesiones', SESSION_REVOKED: 'Cerró una sesión',
  VIEW: 'Consulta', DB_INSERT: 'Alta de registro', DB_UPDATE: 'Modificación', DB_DELETE: 'Eliminación',
  NOTE_SIGNED: 'Firmó nota', SHARE_REQUESTED: 'Solicitó notas', SHARE_PROPOSED: 'Propuso compartir notas',
  SHARE_APPROVED: 'Aprobó compartir notas', SHARE_REJECTED: 'Rechazó compartir notas', SHARE_DECLINED: 'Declinó solicitud de notas',
  SHARE_REVOKED: 'Revocó acceso a notas',
  PRESCRIPTION_ISSUED: 'Emitió receta', PRESCRIPTION_PRINTED: 'Imprimió receta', PRESCRIPTION_CANCELLED: 'Canceló receta',
  STUDY_ORDER_PRINTED: 'Imprimió solicitud de estudio', CLINIC_UPDATED: 'Cambió datos de la clínica',
  REPORT_SIGNED: 'Firmó informe de evaluación', REPORT_PRINTED: 'Imprimió informe de evaluación',
  LETTER_APPROVED: 'Aprobó carta', LETTER_PRINTED: 'Imprimió carta', LETTER_CANCELLED: 'Canceló carta',
  CONSENT_SIGNED: 'Recabó consentimiento firmado', CONSENT_PRINTED: 'Imprimió consentimiento', CONSENT_REVOKED: 'Revocó consentimiento',
  CHARGE_CREATED: 'Registró cargo', CHARGE_DISCOUNTED: 'Aplicó descuento', CHARGE_CANCELLED: 'Canceló cargo',
  PACKAGE_SOLD: 'Vendió paquete', PACKAGE_CANCELLED: 'Canceló paquete', PAYMENT_RECEIVED: 'Registró pago', PAYMENT_VOIDED: 'Anuló pago',
  RECEIPT_PRINTED: 'Imprimió recibo', CASH_OPENED: 'Abrió caja', CASH_CLOSED: 'Hizo corte de caja',
  BILLING_SETTINGS_UPDATED: 'Cambió política de cobro',
  REMINDER_CONFIRMED: 'Confirmó cita desde el recordatorio', REMINDER_CANCELLED: 'Canceló cita desde el recordatorio',
  REMINDER_SETTINGS_UPDATED: 'Cambió recordatorios automáticos',
  INVOICE_ISSUED: 'Timbró factura', INVOICE_CANCELLED: 'Canceló factura', INVOICE_CANCEL_REQUESTED: 'Pidió cancelar factura',
  INVOICE_REPLACED: 'Sustituyó factura', INVOICE_EMAILED: 'Envió factura por correo', INVOICE_DOWNLOADED: 'Descargó factura',
  TAX_PROFILE_CREATED: 'Capturó datos fiscales', TAX_PROFILE_ARCHIVED: 'Archivó datos fiscales', INVOICING_SETTINGS_UPDATED: 'Cambió datos fiscales de la clínica',
};

export type Tone = 'slate' | 'green' | 'blue' | 'amber' | 'red' | 'violet';

export function fullName(p: { first_name: string; last_name: string; second_last_name?: string | null }) {
  return [p.first_name, p.last_name, p.second_last_name].filter(Boolean).join(' ');
}

export function age(birth?: string | null): number | null {
  if (!birth) return null;
  const b = new Date(birth);
  const now = new Date();
  let a = now.getFullYear() - b.getUTCFullYear();
  if (now.getMonth() < b.getUTCMonth() || (now.getMonth() === b.getUTCMonth() && now.getDate() < b.getUTCDate())) a--;
  return a;
}

const dtf = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('es-MX', o);
export const fmtDate = (d: string | Date) => dtf({ day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(d));
export const fmtDateLong = (d: string | Date) => dtf({ weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(d));
export const fmtTime = (d: string | Date) => dtf({ hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
export const fmtDateTime = (d: string | Date) => dtf({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));

/** "YYYY-MM-DD" de una fecha en hora local del navegador. */
export function localDate(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** Valor para <input type="datetime-local"> en hora local. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${localDate(d)}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** Mayúscula solo en la primera letra («Martes, 8 de diciembre»), a diferencia de CSS capitalize. */
export const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- Fase 2: capa clínica
export const RISK: Record<string, { label: string; tone: Tone }> = {
  SIN_RIESGO: { label: 'Sin riesgo identificado', tone: 'slate' },
  BAJO: { label: 'Riesgo bajo', tone: 'blue' },
  MODERADO: { label: 'Riesgo moderado', tone: 'amber' },
  ALTO: { label: 'Riesgo alto', tone: 'red' },
};
export const DIAGNOSIS_STATUS: Record<string, { label: string; tone: Tone }> = {
  EN_ESTUDIO: { label: 'En estudio', tone: 'amber' },
  ACTIVO: { label: 'Activo', tone: 'green' },
  EN_REMISION: { label: 'En remisión', tone: 'blue' },
  RESUELTO: { label: 'Resuelto', tone: 'slate' },
  DESCARTADO: { label: 'Descartado', tone: 'slate' },
};
/** Campos de la ficha clínica (capa compartida con el equipo tratante). */
export const SUMMARY_FIELDS: { key: string; label: string; hint?: string }[] = [
  { key: 'motivoConsulta', label: 'Motivo de consulta' },
  { key: 'padecimientoActual', label: 'Padecimiento actual' },
  { key: 'antecedentesPsiquiatricos', label: 'Antecedentes psiquiátricos y psicológicos', hint: 'Tratamientos previos, hospitalizaciones, intentos.' },
  { key: 'antecedentesPersonales', label: 'Antecedentes personales', hint: 'Desarrollo, escolaridad, trabajo, relaciones.' },
  { key: 'antecedentesFamiliares', label: 'Antecedentes familiares' },
  { key: 'antecedentesMedicos', label: 'Antecedentes médicos' },
  { key: 'alergias', label: 'Alergias' },
  { key: 'medicacionActual', label: 'Medicación actual' },
  { key: 'consumoSustancias', label: 'Consumo de sustancias' },
  { key: 'planTratamiento', label: 'Plan de tratamiento', hint: 'Objetivos y enfoque acordados por el equipo.' },
];
export const NOTE_KIND: Record<string, string> = NOTE_KIND_LABEL;
export const SHARE_STATUS: Record<string, { label: string; tone: Tone }> = {
  SOLICITADA: { label: 'Solicitada', tone: 'amber' },
  PROPUESTA: { label: 'Por aprobar', tone: 'blue' },
  APROBADA: { label: 'Aprobada', tone: 'green' },
  RECHAZADA: { label: 'Rechazada', tone: 'red' },
  DECLINADA: { label: 'Declinada', tone: 'slate' },
  REVOCADA: { label: 'Revocada', tone: 'slate' },
};
/** Fecha "YYYY-MM-DD" (sin hora) para mostrar, sin que la zona horaria la corra de día. */
export const fmtDay = (d: string) => fmtDate(`${d.slice(0, 10)}T12:00:00`);

// --- Fase 3: psiquiatría -------------------------------------------------
export const CONTROLLED: Record<string, { label: string; short: string }> = {
  NO: { label: 'No controlado', short: '' },
  PSICOTROPICO_II_III: { label: 'Psicotrópico grupos II–III (receta retenida, se surte una vez)', short: 'Psicotrópico II–III' },
  PSICOTROPICO_IV: { label: 'Psicotrópico grupo IV (hasta 3 surtidos en 6 meses)', short: 'Psicotrópico IV' },
};
export const MED_STATUS: Record<string, { label: string; tone: Tone }> = {
  ACTIVO: { label: 'Activo', tone: 'green' },
  SUSPENDIDO: { label: 'Suspendido', tone: 'amber' },
  TERMINADO: { label: 'Terminado', tone: 'slate' },
};
export const RX_STATUS: Record<string, { label: string; tone: Tone }> = {
  EMITIDA: { label: 'Emitida', tone: 'green' },
  CANCELADA: { label: 'Cancelada', tone: 'red' },
};
export const STUDY_KIND: Record<string, string> = { LABORATORIO: 'Laboratorio', GABINETE: 'Gabinete', IMAGEN: 'Imagen', OTRO: 'Otro' };
export const STUDY_STATUS: Record<string, { label: string; tone: Tone }> = {
  SOLICITADO: { label: 'Pendiente de resultado', tone: 'amber' },
  CON_RESULTADO: { label: 'Con resultado', tone: 'green' },
  CANCELADO: { label: 'Cancelado', tone: 'slate' },
};

// --- Fase 4: evaluación y documentos -----------------------------------
export const REPORT_FIELDS: { key: string; label: string; hint?: string; required?: boolean; rows?: number }[] = [
  { key: 'motivo', label: 'Motivo de la evaluación', hint: 'Quién la solicita y para qué.' },
  { key: 'antecedentes', label: 'Antecedentes relevantes' },
  { key: 'instrumentos', label: 'Instrumentos y procedimientos', hint: 'Entrevistas, pruebas aplicadas y fechas.' },
  { key: 'resultados', label: 'Resultados', required: true, rows: 6 },
  { key: 'impresion', label: 'Impresión diagnóstica', hint: 'Con código CIE-10/CIE-11 o DSM-5-TR si aplica.' },
  { key: 'conclusiones', label: 'Conclusiones', required: true, rows: 4 },
  { key: 'recomendaciones', label: 'Recomendaciones', rows: 4 },
];
export const LETTER_KIND: Record<string, string> = {
  CONSTANCIA_ASISTENCIA: 'Constancia de asistencia', CONSTANCIA_TRATAMIENTO: 'Constancia de tratamiento', CARTA_ALTA: 'Carta de alta', OTRA: 'Otra carta',
};
export const LETTER_STATUS: Record<string, { label: string; tone: Tone }> = {
  SOLICITADA: { label: 'Por aprobar', tone: 'amber' }, APROBADA: { label: 'Lista para entregar', tone: 'blue' },
  ENTREGADA: { label: 'Entregada', tone: 'green' }, RECHAZADA: { label: 'No aprobada', tone: 'slate' }, CANCELADA: { label: 'Cancelada', tone: 'red' },
};
export const DELIVERY_METHOD: Record<string, string> = { IMPRESA: 'Impresa, en mano', CORREO: 'Por correo electrónico', OTRO: 'Otro medio' };
export const CONSENT_KIND: Record<string, string> = {
  TRATAMIENTO_PSICOLOGICO: 'Tratamiento psicológico', TRATAMIENTO_PSIQUIATRICO: 'Tratamiento psiquiátrico',
  AVISO_PRIVACIDAD: 'Aviso de privacidad', TELECONSULTA: 'Teleconsulta', OTRO: 'Otro',
};
