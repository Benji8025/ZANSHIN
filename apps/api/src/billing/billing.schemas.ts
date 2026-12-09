import { z } from 'zod';

export const PAYMENT_METHODS = ['EFECTIVO', 'TRANSFERENCIA', 'TARJETA_DEBITO', 'TARJETA_CREDITO', 'OTRO'] as const;

/** Pesos con centavos: positivos, a lo más 2 decimales y un tope razonable para una clínica. */
const money = z.coerce.number().finite().min(0).max(500_000)
  .refine((n) => Math.round(n * 100) === Number((n * 100).toFixed(6)), 'Máximo dos decimales');
const positive = money.refine((n) => n > 0, 'Debe ser mayor a cero');
const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((s) => (s ? s : undefined));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida');

export const reasonSchema = z.object({ reason: text(500).min(5, 'Escribe el motivo (mínimo 5 caracteres)') });

export const chargeSchema = z.object({
  description: text(200).min(3, 'Describe el cargo'),
  amount: positive,
  serviceDate: isoDate.optional(),
  /** Para cobrar una cita a la que asistió el paciente pero cuyo servicio no tiene precio. */
  appointmentId: z.uuid().optional(),
});

export const discountSchema = z.object({
  amount: positive,
  reason: text(300).min(5, 'Escribe el motivo del descuento'),
});

export const packageSchema = z.object({
  name: text(120).min(3, 'Ponle nombre al paquete'),
  discipline: z.enum(['PSICOLOGIA', 'PSIQUIATRIA']),
  serviceTypeId: z.uuid().optional(),
  sessionsTotal: z.coerce.number().int().min(1).max(60),
  price: money,
  expiresOn: isoDate.optional(),
});

export const paymentSchema = z.object({
  amount: positive,
  method: z.enum(PAYMENT_METHODS),
  reference: optText(120),
  payerName: optText(200),
  notes: optText(500),
  /** Anticipo de una cita (se pide al confirmar). */
  appointmentId: z.uuid().optional(),
});

export const openCashSchema = z.object({ openingAmount: money });
export const closeCashSchema = z.object({ countedAmount: money, notes: optText(1000) });

export const rangeSchema = z.object({ from: isoDate.optional(), to: isoDate.optional() });

export const settingsSchema = z.object({
  noShowFeePct: z.coerce.number().int().min(0).max(200),
  depositPct: z.coerce.number().int().min(0).max(100).optional(),
  cancelNoticeHours: z.coerce.number().int().min(0).max(168).optional(),
  paymentInstructions: z.string().trim().max(1000).optional(),
});
