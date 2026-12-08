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
