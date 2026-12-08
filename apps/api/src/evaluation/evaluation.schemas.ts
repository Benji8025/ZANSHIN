import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => v || undefined);

/** Prueba calificada por el sistema (PHQ-9, GAD-7, AUDIT) u otra capturada a mano. */
export const createResultSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('CALIFICADA'),
    instrument: z.string().regex(/^[A-Z0-9_]{2,30}$/),
    administeredOn: isoDate,
    answers: z.array(z.number().int().min(0).max(10)).min(1).max(100),
    notes: optText(2000),
  }),
  z.object({
    mode: z.literal('CAPTURADA'),
    instrumentName: z.string().trim().min(2).max(160),
    administeredOn: isoDate,
    totalScore: z.number().min(-1000).max(100000).optional(),
    classification: optText(80),
    subscales: z.array(z.object({ name: z.string().trim().min(1).max(80), score: z.string().trim().min(1).max(40) })).max(40).default([]),
    interpretation: z.string().trim().min(2, 'Escribe la interpretación').max(8000),
  }),
]);

export const voidSchema = z.object({ reason: z.string().trim().min(5, 'Explica el motivo (mínimo 5 caracteres)').max(500) });

export const REPORT_FIELDS = ['motivo', 'antecedentes', 'instrumentos', 'resultados', 'impresion', 'conclusiones', 'recomendaciones'] as const;
export const reportContentSchema = z.object(
  Object.fromEntries(REPORT_FIELDS.map((f) => [f, z.string().max(20000).default('')])) as Record<(typeof REPORT_FIELDS)[number], z.ZodDefault<z.ZodString>>,
);
export type ReportContent = z.infer<typeof reportContentSchema>;

export const createReportSchema = z.object({
  title: z.string().trim().min(3).max(160).default('Informe de evaluación psicológica'),
  content: reportContentSchema.default(Object.fromEntries(REPORT_FIELDS.map((f) => [f, ''])) as ReportContent),
  resultIds: z.array(z.uuid()).max(30).default([]),
});
export const updateReportSchema = z.object({
  title: z.string().trim().min(3).max(160).optional(),
  content: reportContentSchema.optional(),
  resultIds: z.array(z.uuid()).max(30).optional(),
});
