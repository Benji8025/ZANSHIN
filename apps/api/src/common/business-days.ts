/**
 * Días hábiles para plazos legales (ARCO): lunes a viernes, sin los días de descanso obligatorio del
 * art. 74 de la Ley Federal del Trabajo. No incluye días inhábiles que la autoridad publique cada año
 * (p. ej. vacaciones de diciembre); por eso los plazos se muestran como referencia y se revisan con el asesor legal.
 */
const iso = (d: Date) => d.toISOString().slice(0, 10);
const nthMonday = (y: number, month: number, n: number) => {
  const d = new Date(Date.UTC(y, month, 1));
  const first = (8 - d.getUTCDay()) % 7;           // días hasta el primer lunes
  return iso(new Date(Date.UTC(y, month, 1 + first + 7 * (n - 1))));
};

export function mxHolidays(y: number): Set<string> {
  const s = new Set([`${y}-01-01`, nthMonday(y, 1, 1), nthMonday(y, 2, 3), `${y}-05-01`, `${y}-09-16`, nthMonday(y, 10, 3), `${y}-12-25`]);
  if ((y - 2024) % 6 === 0) s.add(`${y}-10-01`);     // transmisión del Poder Ejecutivo Federal
  return s;
}

export function isBusinessDay(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  const wd = d.getUTCDay();
  return wd !== 0 && wd !== 6 && !mxHolidays(d.getUTCFullYear()).has(day);
}

/** Suma n días hábiles a una fecha (AAAA-MM-DD); el día de inicio no cuenta. */
export function addBusinessDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (isBusinessDay(iso(d))) left--;
  }
  return iso(d);
}

/** Días hábiles que faltan de hoy a la fecha límite (negativo si ya venció). */
export function businessDaysUntil(today: string, due: string) {
  if (today === due) return 0;
  const sign = today < due ? 1 : -1;
  const d = new Date(`${today}T12:00:00Z`);
  let count = 0;
  while (iso(d) !== due) {
    d.setUTCDate(d.getUTCDate() + sign);
    if (isBusinessDay(iso(d))) count += sign;
  }
  return count;
}
