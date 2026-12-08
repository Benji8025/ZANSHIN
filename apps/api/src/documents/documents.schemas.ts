import { z } from 'zod';

export const LETTER_KINDS = ['CONSTANCIA_ASISTENCIA', 'CONSTANCIA_TRATAMIENTO', 'CARTA_ALTA', 'OTRA'] as const;
export const CONSENT_KINDS = ['TRATAMIENTO_PSICOLOGICO', 'TRATAMIENTO_PSIQUIATRICO', 'AVISO_PRIVACIDAD', 'TELECONSULTA', 'OTRO'] as const;

export const letterKindParam = z.enum(LETTER_KINDS);
export const consentKindParam = z.enum(CONSENT_KINDS);

const addressee = z.string().trim().min(3, 'Escribe a quién va dirigida').max(200);

export const letterRequestSchema = z.object({
  kind: z.enum(LETTER_KINDS),
  signerId: z.uuid(),
  addressee: addressee.default('A quien corresponda'),
  title: z.string().trim().min(3).max(160).optional(),
});

export const letterUpdateSchema = z.object({
  addressee: addressee.optional(),
  title: z.string().trim().min(3).max(160).optional(),
  body: z.string().trim().min(10, 'El texto es muy corto').max(8000).optional(),
}).refine((v) => v.addressee || v.title || v.body, 'Nada que cambiar');

export const reasonSchema = z.object({ reason: z.string().trim().min(5, 'Explica el motivo (mínimo 5 caracteres)').max(500) });

export const deliverSchema = z.object({
  method: z.enum(['IMPRESA', 'CORREO', 'OTRO']),
  deliveredTo: z.string().trim().min(3, 'Indica a quién se entregó').max(200),
});

export const templateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(10).max(8000),
});

export const consentTemplateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(20).max(20000),
});

export const consentSignSchema = z.object({
  kind: z.enum(CONSENT_KINDS),
  templateId: z.uuid(),
  signerKind: z.enum(['PACIENTE', 'TUTOR']),
  guardianId: z.uuid().optional(),
  /** PNG de la firma en base64 (data URL o crudo). */
  signature: z.string().min(100).max(420_000),
}).refine((v) => (v.signerKind === 'TUTOR') === !!v.guardianId, { message: 'Si firma un tutor, elige cuál', path: ['guardianId'] });

export const consentPreviewSchema = z.object({
  kind: z.enum(CONSENT_KINDS),
  signerKind: z.enum(['PACIENTE', 'TUTOR']),
  guardianId: z.uuid().optional(),
});
