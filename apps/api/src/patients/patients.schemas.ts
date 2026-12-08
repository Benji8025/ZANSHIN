import { z } from 'zod';

const phone = z.string().trim().min(7).max(30);
const curp = z.string().trim().toUpperCase().regex(/^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/, 'CURP con formato inválido');

export const guardianSchema = z.object({
  fullName: z.string().trim().min(2).max(200),
  relationship: z.string().trim().min(2).max(60),
  phone: phone.optional(),
  email: z.email().max(200).optional(),
  isLegalRepresentative: z.boolean().default(true),
  signsConsents: z.boolean().default(true),
  receivesReminders: z.boolean().default(true),
}).refine((g) => g.phone || g.email, { message: 'El tutor necesita teléfono o correo' });

export const PATIENT_STATUSES = ['PENDIENTE_PRIMERA_VEZ', 'ACTIVO', 'EN_PAUSA', 'SEGUIMIENTO', 'ALTA', 'BAJA'] as const;
export const ASSIGNMENT_STATUSES = ['ACTIVO', 'EN_PAUSA', 'SEGUIMIENTO', 'ALTA', 'BAJA'] as const;

const patientFields = {
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  secondLastName: z.string().trim().max(100).optional(),
  preferredName: z.string().trim().max(100).optional(),
  birthDate: z.iso.date().optional(),
  sex: z.enum(['F', 'M', 'X']).optional(),
  genderIdentity: z.string().trim().max(60).optional(),
  curp: curp.optional(),
  phone: phone.optional(),
  email: z.email().max(200).optional(),
  address: z.string().trim().max(300).optional(),
  emergencyContactName: z.string().trim().max(200).optional(),
  emergencyContactPhone: phone.optional(),
  preferredChannel: z.enum(['WHATSAPP', 'EMAIL', 'SMS', 'LLAMADA']).default('WHATSAPP'),
  adminNotes: z.string().max(2000).optional(),
};

export const createPatientSchema = z.object({
  ...patientFields,
  guardians: z.array(guardianSchema).max(5).default([]),
  assignTo: z.array(z.uuid()).max(4).default([]),     // profesionales del equipo tratante inicial
});
export const updatePatientSchema = z.object(
  Object.fromEntries(Object.entries(patientFields).map(([k, v]) => [k, (v as z.ZodType).nullable().optional()])),
) as z.ZodObject<{ [K in keyof typeof patientFields]: z.ZodOptional<z.ZodNullable<(typeof patientFields)[K]>> }>;

export const listPatientsSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(PATIENT_STATUSES).optional(),
  professionalId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const statusChangeSchema = z.object({
  status: z.enum(PATIENT_STATUSES),
  reason: z.string().trim().min(3).max(500),
});
export const assignmentStatusSchema = z.object({
  status: z.enum(ASSIGNMENT_STATUSES),
  reason: z.string().trim().min(3).max(500),
});
export const createAssignmentSchema = z.object({
  professionalId: z.uuid(),
  isPrimary: z.boolean().default(true),
});

export type CreatePatient = z.infer<typeof createPatientSchema>;
export type UpdatePatient = z.infer<typeof updatePatientSchema>;
export type Guardian = z.infer<typeof guardianSchema>;
