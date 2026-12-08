import { z } from 'zod';

const longText = z.string().trim().max(10_000);

/** Ficha clínica (capa compartida con el equipo tratante). Se guarda cifrada como JSON. */
export const SUMMARY_FIELDS = [
  'motivoConsulta', 'padecimientoActual', 'antecedentesPersonales', 'antecedentesFamiliares',
  'antecedentesPsiquiatricos', 'antecedentesMedicos', 'alergias', 'medicacionActual',
  'consumoSustancias', 'planTratamiento',
] as const;
export const summaryDataSchema = z.object(
  Object.fromEntries(SUMMARY_FIELDS.map((f) => [f, longText.default('')])) as Record<(typeof SUMMARY_FIELDS)[number], z.ZodDefault<typeof longText>>,
).strict();
export type SummaryData = z.infer<typeof summaryDataSchema>;

export const RISK_LEVELS = ['SIN_RIESGO', 'BAJO', 'MODERADO', 'ALTO'] as const;

export const updateSummarySchema = z.object({
  data: summaryDataSchema,
  riskLevel: z.enum(RISK_LEVELS),
  /** La versión que se editó (0 si aún no hay ficha). Si alguien guardó antes, se responde 409. */
  version: z.number().int().min(0),
});

export const DIAGNOSIS_STATUSES = ['EN_ESTUDIO', 'ACTIVO', 'EN_REMISION', 'RESUELTO', 'DESCARTADO'] as const;
export const createDiagnosisSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9.\-]{1,9}$/, 'Código CIE inválido (p. ej. F32.1 o 6A70)'),
  description: z.string().trim().min(3).max(300),
  status: z.enum(DIAGNOSIS_STATUSES).default('ACTIVO'),
  isPrimary: z.boolean().default(false),
  diagnosedOn: z.iso.date().optional(),
});
export const updateDiagnosisSchema = z.object({
  status: z.enum(DIAGNOSIS_STATUSES).optional(),
  isPrimary: z.boolean().optional(),
  description: z.string().trim().min(3).max(300).optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Nada que cambiar' });

/** Plantilla de nota de sesión. Detallada y privada: la ven su autor y Dirección. */
export const NOTE_FIELDS = ['temas', 'observaciones', 'intervencion', 'plan', 'riesgo'] as const;
export const noteContentSchema = z.object(
  Object.fromEntries(NOTE_FIELDS.map((f) => [f, longText.default('')])) as Record<(typeof NOTE_FIELDS)[number], z.ZodDefault<typeof longText>>,
).strict();
export type NoteContent = z.infer<typeof noteContentSchema>;

export const NOTE_KINDS = ['PRIMERA_VEZ', 'SEGUIMIENTO', 'INTERCONSULTA', 'CRISIS', 'CIERRE', 'OTRA'] as const;
export const createNoteSchema = z.object({
  sessionDate: z.iso.date(),
  kind: z.enum(NOTE_KINDS).default('SEGUIMIENTO'),
  appointmentId: z.uuid().optional(),
  content: noteContentSchema,
});
export const updateNoteSchema = z.object({
  sessionDate: z.iso.date().optional(),
  kind: z.enum(NOTE_KINDS).optional(),
  content: noteContentSchema.optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Nada que cambiar' });

export const addendumSchema = z.object({ text: z.string().trim().min(5).max(10_000) });

/** Compartición (D4). */
const shareTerms = {
  scope: z.enum(['TODAS', 'SELECCION']),
  noteIds: z.array(z.uuid()).max(200).optional(),
  validDays: z.number().int().min(1).max(180),
  reason: z.string().trim().min(5).max(1000),
};
const selectionNeedsNotes = (v: { scope: string; noteIds?: string[] }) => v.scope !== 'SELECCION' || !!v.noteIds?.length;
const selectionMsg = { message: 'Elige al menos una nota', path: ['noteIds'] };

export const shareRequestSchema = z.object({ authorId: z.uuid(), reason: z.string().trim().min(5).max(1000) });
export const shareProposalSchema = z.object({ granteeId: z.uuid(), ...shareTerms }).refine(selectionNeedsNotes, selectionMsg);
export const shareProposeFromRequestSchema = z.object(shareTerms).refine(selectionNeedsNotes, selectionMsg);
export const shareDecisionSchema = z.object({ reason: z.string().trim().max(1000).optional() });
export const shareRejectSchema = z.object({ reason: z.string().trim().min(5).max(1000) });
