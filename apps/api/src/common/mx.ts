/** Utilidades de formato para México. */

/** Normaliza un teléfono mexicano a formato internacional sin "+": 52 + 10 dígitos. */
export function normalizeMxPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return `52${digits}`;
  if (digits.length === 12 && digits.startsWith('52')) return digits;
  if (digits.length === 13 && digits.startsWith('521')) return `52${digits.slice(3)}`; // formato móvil antiguo
  return null;
}

export function formatDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('es-MX', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(d);
}

export function formatTime(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('es-MX', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

/** Partes de fecha/hora locales de un instante en una zona horaria. */
export function localParts(d: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(d).map((p) => [p.type, p.value]));
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`, weekday };
}

export function isAdult(birthDate: string | Date | null | undefined, today = new Date()): boolean {
  if (!birthDate) return true; // sin fecha no se puede afirmar que es menor; la UI la pide
  const b = new Date(birthDate);
  const eighteen = new Date(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate());
  return eighteen <= today;
}

export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
}
