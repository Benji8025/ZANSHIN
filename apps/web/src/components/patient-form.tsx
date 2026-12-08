'use client';
import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { age } from '@/lib/labels';
import { Button, Checkbox, Field, Input, Select, Textarea } from './ui';

export interface GuardianDraft {
  fullName: string; relationship: string; phone: string; email: string;
  isLegalRepresentative: boolean; signsConsents: boolean; receivesReminders: boolean;
}
export const emptyGuardian = (): GuardianDraft => ({ fullName: '', relationship: '', phone: '', email: '',
  isLegalRepresentative: true, signsConsents: true, receivesReminders: true });

export interface PatientDraft {
  firstName: string; lastName: string; secondLastName: string; preferredName: string; birthDate: string;
  sex: string; genderIdentity: string; curp: string; phone: string; email: string; address: string;
  emergencyContactName: string; emergencyContactPhone: string; preferredChannel: string; adminNotes: string;
}
export const emptyPatient = (): PatientDraft => ({ firstName: '', lastName: '', secondLastName: '', preferredName: '', birthDate: '',
  sex: '', genderIdentity: '', curp: '', phone: '', email: '', address: '', emergencyContactName: '', emergencyContactPhone: '',
  preferredChannel: 'WHATSAPP', adminNotes: '' });

/** Convierte el borrador al cuerpo de la API: los campos vacíos se omiten (alta) o se vacían (edición). */
export function patientBody(d: PatientDraft, mode: 'create' | 'update') {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d)) {
    const val = typeof v === 'string' ? v.trim() : v;
    if (val === '') { if (mode === 'update' && !['firstName', 'lastName', 'preferredChannel'].includes(k)) out[k] = null; }
    else out[k] = val;
  }
  return out;
}
export function guardianBody(g: GuardianDraft) {
  return { ...g, phone: g.phone.trim() || undefined, email: g.email.trim() || undefined };
}

export function PatientFields({ value, onChange }: { value: PatientDraft; onChange: (v: PatientDraft) => void }) {
  const set = (k: keyof PatientDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  const years = age(value.birthDate);
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Field label="Nombre(s) *"><Input required value={value.firstName} onChange={set('firstName')} /></Field>
      <Field label="Primer apellido *"><Input required value={value.lastName} onChange={set('lastName')} /></Field>
      <Field label="Segundo apellido"><Input value={value.secondLastName} onChange={set('secondLastName')} /></Field>
      <Field label="Fecha de nacimiento" hint={years !== null ? `${years} años${years < 18 ? ' · menor de edad' : ''}` : undefined}>
        <Input type="date" value={value.birthDate} onChange={set('birthDate')} max={new Date().toISOString().slice(0, 10)} />
      </Field>
      <Field label="Sexo">
        <Select value={value.sex} onChange={set('sex')}>
          <option value="">—</option><option value="F">Femenino</option><option value="M">Masculino</option><option value="X">Otro / no binario</option>
        </Select>
      </Field>
      <Field label="Cómo prefiere que le llamen"><Input value={value.preferredName} onChange={set('preferredName')} /></Field>
      <Field label="CURP"><Input value={value.curp} maxLength={18} onChange={(e) => onChange({ ...value, curp: e.target.value.toUpperCase() })} /></Field>
      <Field label="Celular"><Input type="tel" value={value.phone} onChange={set('phone')} placeholder="10 dígitos" /></Field>
      <Field label="Correo"><Input type="email" value={value.email} onChange={set('email')} /></Field>
      <Field label="Canal preferido">
        <Select value={value.preferredChannel} onChange={set('preferredChannel')}>
          <option value="WHATSAPP">WhatsApp</option><option value="EMAIL">Correo</option><option value="SMS">SMS</option><option value="LLAMADA">Llamada</option>
        </Select>
      </Field>
      <Field label="Contacto de emergencia"><Input value={value.emergencyContactName} onChange={set('emergencyContactName')} /></Field>
      <Field label="Teléfono de emergencia"><Input type="tel" value={value.emergencyContactPhone} onChange={set('emergencyContactPhone')} /></Field>
      <Field label="Domicilio" className="sm:col-span-3"><Input value={value.address} onChange={set('address')} /></Field>
      <Field label="Notas administrativas" className="sm:col-span-3" hint="Pagos, horarios preferidos, facturación. Nunca información clínica.">
        <Textarea value={value.adminNotes} onChange={set('adminNotes')} maxLength={2000} />
      </Field>
    </div>
  );
}

export function GuardianFields({ value, onChange, onRemove }: { value: GuardianDraft; onChange: (g: GuardianDraft) => void; onRemove?: () => void }) {
  const set = (k: keyof GuardianDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="space-y-3 rounded-md border border-slate-200 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre completo *"><Input required value={value.fullName} onChange={set('fullName')} /></Field>
        <Field label="Parentesco *"><Input required placeholder="madre, padre, tutor legal…" value={value.relationship} onChange={set('relationship')} /></Field>
        <Field label="Celular"><Input type="tel" value={value.phone} onChange={set('phone')} /></Field>
        <Field label="Correo"><Input type="email" value={value.email} onChange={set('email')} /></Field>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox label="Representante legal" checked={value.isLegalRepresentative} onChange={(v) => onChange({ ...value, isLegalRepresentative: v })} />
        <Checkbox label="Firma consentimientos" checked={value.signsConsents} onChange={(v) => onChange({ ...value, signsConsents: v })} />
        <Checkbox label="Recibe recordatorios" checked={value.receivesReminders} onChange={(v) => onChange({ ...value, receivesReminders: v })} />
        {onRemove && <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={onRemove}><Trash2 className="size-4" />Quitar</Button>}
      </div>
    </div>
  );
}

/** Lista editable de tutores para el alta de un paciente. */
export function GuardianList({ value, onChange, required }: { value: GuardianDraft[]; onChange: (g: GuardianDraft[]) => void; required: boolean }) {
  useEffect(() => { if (required && !value.length) onChange([emptyGuardian()]); }, [required, value.length, onChange]);
  return (
    <div className="space-y-3">
      {value.map((g, i) => (
        <GuardianFields key={i} value={g} onChange={(ng) => onChange(value.map((x, j) => (j === i ? ng : x)))}
          onRemove={required && value.length === 1 ? undefined : () => onChange(value.filter((_, j) => j !== i))} />
      ))}
      <Button type="button" size="sm" variant="secondary" onClick={() => onChange([...value, emptyGuardian()])}><Plus className="size-4" />Agregar tutor</Button>
    </div>
  );
}

export function useIsMinor(birthDate: string) {
  const [minor, setMinor] = useState(false);
  useEffect(() => { const a = age(birthDate); setMinor(a !== null && a < 18); }, [birthDate]);
  return minor;
}
