import { z } from 'zod';

const text = (max: number) => z.string().trim().max(max);
const optText = (max: number) => text(max).optional().transform((v) => v || undefined);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');

export const CONTROLLED = ['NO', 'PSICOTROPICO_II_III', 'PSICOTROPICO_IV'] as const;
export type Controlled = (typeof CONTROLLED)[number];

/** Un medicamento de la receta. Todo se imprime tal cual. */
export const rxItemSchema = z.object({
  genericName: text(120).min(2, 'Escribe el nombre genérico'),
  brandName: optText(120),
  presentation: text(160).min(2, 'Escribe la presentación (p. ej. tabletas de 50 mg)'),
  dose: text(120).min(1, 'Escribe la dosis'),
  route: text(60).default('Oral'),
  frequency: text(160).min(2, 'Escribe la frecuencia'),
  duration: text(120).min(1, 'Escribe la duración del tratamiento'),
  quantity: text(120).min(1, 'Escribe la cantidad a surtir'),
  instructions: optText(500),
  controlled: z.enum(CONTROLLED).default('NO'),
  addToActive: z.boolean().default(true),     // alimentar la lista de medicamentos activos
});
export type RxItem = z.infer<typeof rxItemSchema>;

export const createPrescriptionSchema = z.object({
  items: z.array(rxItemSchema).min(1, 'Agrega al menos un medicamento').max(8),
  diagnosis: optText(300),
  weightKg: z.number().positive().max(400).optional(),
  heightCm: z.number().positive().max(250).optional(),
  bloodPressure: z.string().trim().regex(/^\d{2,3}\/\d{2,3}$/, 'Tensión arterial como 120/80').optional(),
  allergies: optText(300),
  generalInstructions: optText(1000),
});

export const cancelSchema = z.object({ reason: text(500).min(5, 'Explica el motivo (mínimo 5 caracteres)') });

export const externalMedicationSchema = z.object({
  genericName: text(120).min(2, 'Escribe el nombre genérico'),
  brandName: optText(120),
  presentation: optText(160),
  dose: optText(120),
  route: optText(60),
  frequency: optText(160),
  controlled: z.enum(CONTROLLED).default('NO'),
  externalPrescriber: optText(160),
  startedOn: isoDate.optional(),
});

export const endMedicationSchema = z.object({
  status: z.enum(['SUSPENDIDO', 'TERMINADO']),
  reason: optText(500),
});

export const STUDY_KINDS = ['LABORATORIO', 'GABINETE', 'IMAGEN', 'OTRO'] as const;
export const orderStudySchema = z.object({
  kind: z.enum(STUDY_KINDS),
  name: text(200).min(2, 'Escribe qué estudio(s) se solicitan'),
  indication: optText(1000),
  fasting: z.boolean().default(false),
});

export const studyResultSchema = z.object({
  resultDate: isoDate,
  summary: text(4000).min(2, 'Escribe la interpretación o un resumen del resultado'),
});

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const studyFileSchema = z.object({
  filename: text(200).min(1),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
  dataBase64: z.string().min(4).max(Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4),
});

export const clinicSchema = z.object({
  name: text(120).min(2),
  legalName: optText(200),
  rfc: z.string().trim().toUpperCase().regex(/^[A-ZÑ&]{3,4}\d{6}[A-Z\d]{3}$/, 'RFC inválido').optional().or(z.literal('').transform(() => undefined)),
  address: optText(300),
  phone: optText(40),
  email: z.string().trim().email('Correo inválido').max(120).optional().or(z.literal('').transform(() => undefined)),
});
