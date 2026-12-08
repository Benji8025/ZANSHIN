import { z } from 'zod';

const text = (min: number, max: number, msg: string) => z.string().trim().min(min, msg).max(max);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida');

export const ARCO_RIGHTS = ['ACCESO', 'RECTIFICACION', 'CANCELACION', 'OPOSICION'] as const;

export const createArcoSchema = z.object({
  patientId: z.uuid(),
  right: z.enum(ARCO_RIGHTS),
  requesterName: text(3, 200, 'Escribe quién solicita'),
  requesterRelation: z.enum(['TITULAR', 'TUTOR', 'REPRESENTANTE']),
  identityDocument: text(2, 200, 'Indica con qué identificación se acreditó'),
  channel: z.enum(['PRESENCIAL', 'CORREO', 'OTRO']),
  contact: z.string().trim().max(200).optional().transform((s) => s || undefined),
  description: text(5, 4000, 'Describe lo que se solicita'),
  receivedOn: isoDate.optional(),
});

export const respondArcoSchema = z.object({
  decision: z.enum(['PROCEDENTE', 'PROCEDENTE_PARCIAL', 'IMPROCEDENTE']),
  response: text(10, 4000, 'Escribe la respuesta (mínimo 10 caracteres)'),
});

export const executeArcoSchema = z.object({
  note: text(5, 4000, 'Describe cómo se atendió'),
  /** Cancelación: bloquear el expediente. Oposición: dejar de enviar mensajes automáticos. */
  confirm: z.literal(true, 'Confirma la acción'),
});

export const listArcoSchema = z.object({ status: z.enum(['abiertas', 'todas']).default('abiertas') });
