import { z } from 'zod';

const rfc = z.string().trim().toUpperCase().regex(/^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/, 'RFC inválido (12 caracteres si es empresa, 13 si es persona)');
const zip = z.string().trim().regex(/^\d{5}$/, 'El código postal tiene 5 dígitos');
const regime = z.string().regex(/^\d{3}$/, 'Elige el régimen fiscal');
/** Como aparece en la Constancia de Situación Fiscal: mayúsculas y sin el régimen societario («S.A. de C.V.»). */
export const legalName = z.string().trim().min(2).max(254).transform((s) => s.toUpperCase().replace(/\s+/g, ' '));

export const taxProfileSchema = z.object({
  rfc, legalName, taxRegime: regime, zip,
  cfdiUse: z.enum(['D01', 'G03', 'S01']),
  email: z.email('Correo inválido').optional().or(z.literal('').transform(() => undefined)),
});

export const issueSchema = z.object({
  taxProfileId: z.uuid(),
  /** Mandar PDF y XML al correo de los datos fiscales (si tiene). */
  sendEmail: z.boolean().default(true),
});

/** Para una factura a nombre del paciente, los datos fiscales nuevos; la global se recalcula sola. */
export const replaceSchema = z.object({ taxProfileId: z.uuid().optional() });

const reason = z.string().trim().min(5, 'Escribe el motivo (mínimo 5 caracteres)').max(500);

export const cancelSchema = z.object({
  motive: z.enum(['02', '03']).optional(),
  reason,
  /** Modo portal: la cancelación quedó «en proceso» en el SAT porque el receptor debe aceptarla. */
  pending: z.boolean().default(false),
});

export const discardSchema = z.object({ reason });

/** XML (texto) y, si se quiere, el PDF que entrega el portal del SAT. */
export const registerSchema = z.object({
  xml: z.string().min(200, 'El XML está vacío o incompleto').max(2_000_000, 'El XML pesa demasiado'),
  pdfBase64: z.string().max(Math.ceil(5 * 1024 * 1024 / 3) * 4 + 4, 'El PDF debe pesar como máximo 5 MB').optional(),
  sendEmail: z.boolean().default(false),
});

export const emailSchema = z.object({ to: z.email('Correo inválido').optional() });

export const periodSchema = z.object({
  year: z.coerce.number().int().min(2022).max(2100),
  month: z.coerce.number().int().min(1).max(12),
});

export const listSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const settingsSchema = z.object({
  legalName, rfc, taxRegime: regime, taxZip: zip,
  invoiceSeries: z.string().trim().toUpperCase().regex(/^[A-Z]{1,10}$/, 'Solo letras (hasta 10)'),
  globalSeries: z.string().trim().toUpperCase().regex(/^[A-Z]{1,10}$/, 'Solo letras (hasta 10)'),
  defaultProductKey: z.string().regex(/^\d{8}$/, 'La clave SAT tiene 8 dígitos'),
  defaultTax: z.enum(['IVA16', 'EXENTO']),
}).refine((s) => s.invoiceSeries !== s.globalSeries, { message: 'Usa series distintas para facturas y factura global', path: ['globalSeries'] });
