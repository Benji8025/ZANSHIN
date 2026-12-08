import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Db } from '../db/db.service';
import type { Actor } from '../common/actor';
import { clinicalAccess } from '../clinical/clinical.service';
import { ageText, ClinicHeader, PatientHeader, Prescriber } from './pdf';

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

export const READ_ONLY_MSG = 'El paciente fue dado de alta o de baja: su expediente es de solo lectura para ti';
const SEX: Record<string, string> = { F: 'Femenino', M: 'Masculino' };

/** Psiquiatría del equipo tratante actual: quien puede recetar, solicitar estudios y cambiar medicamentos. */
export async function assertPsychiatryTeam(db: Db, actor: Actor, patientId: string) {
  const acc = await clinicalAccess(db, patientId);
  if (!actor.roles.includes('PSIQUIATRIA')) throw new ForbiddenException('Solo psiquiatría puede hacer esto');
  if (!acc.equipo) throw new ForbiddenException(acc.anterior ? READ_ONLY_MSG : 'No formas parte del equipo tratante de este paciente');
  return acc;
}

/** Datos del encabezado de un documento médico: clínica, médico (con cédula) y paciente. */
export async function documentParties(db: Db, patientId: string, prescriberId: string) {
  const { rows: [c] } = await db.query(
    `SELECT name, legal_name, rfc, address, phone, email, timezone FROM clinics WHERE id = app_clinic_id()`);
  const { rows: [pr] } = await db.query(
    `SELECT coalesce(pp.display_name, u.full_name) AS name, pp.professional_license, pp.specialty, pp.specialty_license, pp.institution
       FROM users u LEFT JOIN professional_profiles pp ON pp.user_id = u.id WHERE u.id = $1`, [prescriberId]);
  const { rows: [p] } = await db.query(
    `SELECT first_name, last_name, second_last_name, birth_date, sex, current_date::text AS today FROM patients WHERE id = $1`, [patientId]);
  const clinic: ClinicHeader = clean({ name: c.name, legalName: c.legal_name, rfc: c.rfc, address: c.address, phone: c.phone, email: c.email });
  const prescriber: Prescriber = { ...clean({ name: pr.name, specialty: pr.specialty, specialtyLicense: pr.specialty_license,
    institution: pr.institution }), license: (pr.professional_license ?? '').trim() };
  const patient: PatientHeader = clean({
    name: [p.first_name, p.last_name, p.second_last_name].filter(Boolean).join(' '),
    age: ageText(p.birth_date, p.today), sex: SEX[p.sex as string] });
  const initials = [p.first_name, p.last_name, p.second_last_name].filter(Boolean).map((s: string) => `${s.trim()[0]?.toUpperCase()}.`).join('');
  return { clinic, prescriber, patient, initials, tz: c.timezone as string };
}

export function requireLicense(p: Prescriber) {
  if (!p.license) {
    throw new BadRequestException('Para emitir documentos médicos necesitas tu cédula profesional registrada. Pide a Dirección que la capture en Usuarios.');
  }
}

/** Quita campos vacíos para que el JSON firmado sea estable. */
function clean<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '')) as T;
}
