'use client';
import { useState, type ReactNode } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CalendarPlus, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe, isFrontDesk } from '@/lib/session';
import { useProfessionals, professionalName } from '@/lib/queries';
import { APPOINTMENT_STATUS, ASSIGNMENT_STATUS, DISCIPLINE, MODALITY, PATIENT_STATUS, age, fmtDate, fmtDateTime, fullName } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner } from '@/components/ui';
import { GuardianFields, PatientFields, emptyGuardian, guardianBody, patientBody, type PatientDraft } from '@/components/patient-form';
import { AppointmentModal, NewAppointmentModal, type Appointment } from '@/components/appointment-modals';
import { ClinicalSummary } from '@/components/clinical-summary';
import { ClinicalNotes } from '@/components/clinical-notes';
import { MedicationSection } from '@/components/medication';
import { StudiesSection } from '@/components/studies';
import { EvaluationSection } from '@/components/evaluation';
import { DocumentsSection } from '@/components/documents';
import { AccountSection } from '@/components/billing';
import { InvoicingSection } from '@/components/invoicing';
import { cx } from '@/components/ui';

interface Guardian { id: string; full_name: string; relationship: string; phone: string | null; email: string | null;
  is_legal_representative: boolean; signs_consents: boolean; receives_reminders: boolean }
interface Assignment { id: string; profesionalId: string; profesional: string; disciplina: string; principal: boolean; status: string; desde: string }
interface Patient {
  id: string; first_name: string; last_name: string; second_last_name: string | null; preferred_name: string | null;
  birth_date: string | null; es_menor: boolean; sex: string | null; gender_identity: string | null; curp: string | null;
  phone: string | null; email: string | null; address: string | null; emergency_contact_name: string | null;
  emergency_contact_phone: string | null; preferred_channel: string; admin_notes: string | null; global_status: string;
  acceso: 'EDICION' | 'SOLO_LECTURA'; equipo_tratante: Assignment[]; tutores: Guardian[];
  no_automatic_messages: boolean; blocked_at: string | null; retain_until: string | null;
}

const SEX: Record<string, string> = { F: 'Femenino', M: 'Masculino', X: 'Otro / no binario' };
const CHANNEL: Record<string, string> = { WHATSAPP: 'WhatsApp', EMAIL: 'Correo', SMS: 'SMS', LLAMADA: 'Llamada' };

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const frontDesk = isFrontDesk(me);
  const patient = useQuery<Patient>({ queryKey: ['patient', id], queryFn: () => api(`/patients/${id}`) });
  const router = useRouter();
  const params = useSearchParams();
  const clinical = can('clinical_shared:read');
  const sections = [{ id: 'datos', label: 'Datos y agenda' },
    ...(clinical ? [{ id: 'ficha', label: 'Ficha clínica' }, { id: 'notas', label: 'Notas de sesión' },
      { id: 'medicacion', label: can('prescriptions:read') ? 'Medicación y recetas' : 'Medicación' }] : []),
    ...(can('medical_studies:read') ? [{ id: 'estudios', label: 'Estudios' }] : []),
    ...(can('psychometrics:read') ? [{ id: 'evaluacion', label: 'Evaluación' }] : []),
    ...(can('letters:draft', 'consents:read') ? [{ id: 'documentos', label: 'Documentos' }] : []),
    ...(can('payments:manage') ? [{ id: 'cuenta', label: 'Cuenta' }] : [])];
  const section = sections.some((x) => x.id === params.get('seccion')) ? params.get('seccion')! : 'datos';
  const goTo = (s: string) => router.replace(`/pacientes/${id}${s === 'datos' ? '' : `?seccion=${s}`}`, { scroll: false });
  const [modal, setModal] = useState<null | 'status' | 'edit' | 'guardian' | 'assign' | 'appointment' | { assignment: Assignment }>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['patient', id] }); qc.invalidateQueries({ queryKey: ['patient-history', id] });
    qc.invalidateQueries({ queryKey: ['patient-appointments', id] }); qc.invalidateQueries({ queryKey: ['patients'] }); };

  if (patient.isLoading) return <Spinner />;
  if (patient.error || !patient.data) return <Alert>{patient.error ? errorText(patient.error) : 'Paciente no encontrado'}</Alert>;
  const p = patient.data;
  const blocked = !!p.blocked_at;
  const readOnly = p.acceso === 'SOLO_LECTURA' || blocked;
  const years = age(p.birth_date);
  const st = PATIENT_STATUS[p.global_status];

  return (
    <>
      <Link href="/pacientes" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="size-4" />Pacientes</Link>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{fullName(p)}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <Badge tone={st.tone}>{st.label}</Badge>
            {years !== null && <span>{years} años</span>}
            {p.es_menor && <Badge tone="amber">Menor de edad</Badge>}
            {p.preferred_name && <span>· Prefiere “{p.preferred_name}”</span>}
            {p.no_automatic_messages && <Badge tone="slate">Sin mensajes automáticos (oposición ARCO)</Badge>}
          </div>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            {can('patients:status_global') && <Button variant="secondary" onClick={() => setModal('status')}>Cambiar status</Button>}
            {frontDesk && <Button variant="secondary" onClick={() => setModal('edit')}><Pencil className="size-4" />Editar datos</Button>}
            {can('agenda:manage_all', 'agenda:manage_own') && <Button onClick={() => setModal('appointment')}><CalendarPlus className="size-4" />Nueva cita</Button>}
          </div>
        )}
      </div>
      {blocked && (
        <div className="mb-4"><Alert><Lock className="mr-1 inline size-4" />
          Expediente <b>bloqueado</b> por una solicitud de cancelación (ARCO) el {new Date(p.blocked_at!).toLocaleDateString('es-MX')}. Solo Dirección lo ve;
          no se modifica ni se agenda. Se conserva hasta el {new Date(`${p.retain_until}T12:00:00`).toLocaleDateString('es-MX')} (NOM-004) y después puede suprimirse.</Alert></div>
      )}
      {readOnly && !blocked && (
        <div className="mb-4"><Alert tone="blue"><Lock className="mr-1 inline size-4" />
          Este paciente fue dado de alta o de baja contigo: puedes consultar su expediente, pero no modificarlo.</Alert></div>
      )}

      {sections.length > 1 && (
        <div className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist">
          {sections.map((x) => (
            <button key={x.id} role="tab" aria-selected={section === x.id} onClick={() => goTo(x.id)}
              className={cx('-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium', section === x.id ? 'border-teal-700 text-teal-800' : 'border-transparent text-slate-500 hover:text-slate-800')}>
              {x.label}
            </button>
          ))}
        </div>
      )}
      {section === 'ficha' && <ClinicalSummary patientId={p.id} />}
      {section === 'notas' && <ClinicalNotes patientId={p.id} team={p.equipo_tratante} />}
      {section === 'medicacion' && <MedicationSection patientId={p.id} />}
      {section === 'estudios' && <StudiesSection patientId={p.id} />}
      {section === 'evaluacion' && <EvaluationSection patientId={p.id} />}
      {section === 'cuenta' && <><AccountSection patientId={p.id} /><div className="mt-8"><InvoicingSection patientId={p.id} /></div></>}
      {section === 'documentos' && <DocumentsSection patientId={p.id} team={p.equipo_tratante} readOnly={readOnly} />}

      {section === 'datos' && <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card title="Datos administrativos">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <Item label="Fecha de nacimiento">{p.birth_date ? fmtDate(`${p.birth_date.slice(0, 10)}T12:00:00`) : '—'}</Item>
              <Item label="Sexo">{p.sex ? SEX[p.sex] : '—'}</Item>
              <Item label="CURP"><span className="font-mono">{p.curp ?? '—'}</span></Item>
              <Item label="Celular">{p.phone ?? '—'}</Item>
              <Item label="Correo">{p.email ?? '—'}</Item>
              <Item label="Canal preferido">{CHANNEL[p.preferred_channel]}</Item>
              <Item label="Contacto de emergencia">{p.emergency_contact_name ? `${p.emergency_contact_name} · ${p.emergency_contact_phone ?? ''}` : '—'}</Item>
              <Item label="Domicilio">{p.address ?? '—'}</Item>
              {p.admin_notes && <Item label="Notas administrativas" wide>{p.admin_notes}</Item>}
            </dl>
          </Card>
          <UpcomingAppointments patientId={p.id} />
          <StatusHistory patientId={p.id} />
        </div>
        <div className="space-y-4">
          <Card title="Equipo tratante" actions={!readOnly && can('assignments:manage') &&
            <Button size="sm" variant="secondary" onClick={() => setModal('assign')}><Plus className="size-4" />Asignar</Button>}>
            {!p.equipo_tratante.length ? <p className="text-sm text-slate-500">Sin profesionales asignados.</p> : (
              <ul className="space-y-3">
                {p.equipo_tratante.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">{a.profesional}</p>
                      <p className="text-xs text-slate-500">{DISCIPLINE[a.disciplina]} · desde {fmtDate(`${a.desde.slice(0, 10)}T12:00:00`)}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Badge tone={ASSIGNMENT_STATUS[a.status].tone}>{ASSIGNMENT_STATUS[a.status].label}</Badge>
                      {!readOnly && (frontDesk || a.profesionalId === me.id) && (
                        <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Cambiar status de la asignación"
                          onClick={() => setModal({ assignment: a })}><Pencil className="size-3.5" /></button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Tutores" actions={!readOnly && frontDesk &&
            <Button size="sm" variant="secondary" onClick={() => setModal('guardian')}><Plus className="size-4" />Agregar</Button>}>
            {!p.tutores.length ? <p className="text-sm text-slate-500">{p.es_menor ? 'Falta registrar un tutor.' : 'Sin tutores registrados.'}</p> : (
              <ul className="space-y-3">
                {p.tutores.map((g) => (
                  <li key={g.id} className="text-sm">
                    <div className="flex items-start justify-between">
                      <p className="font-medium">{g.full_name} <span className="font-normal text-slate-500">· {g.relationship}</span></p>
                      {!readOnly && frontDesk && <ArchiveGuardian id={g.id} onDone={refresh} />}
                    </div>
                    <p className="text-slate-600">{[g.phone, g.email].filter(Boolean).join(' · ')}</p>
                    <p className="text-xs text-slate-500">
                      {[g.is_legal_representative && 'Representante legal', g.signs_consents && 'Firma consentimientos', g.receives_reminders && 'Recibe recordatorios'].filter(Boolean).join(' · ')}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>}

      {modal === 'status' && <StatusModal patient={p} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'edit' && <EditModal patient={p} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'guardian' && <GuardianModal patientId={p.id} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'assign' && <AssignModal patient={p} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && <AssignmentStatusModal assignment={modal.assignment} onClose={() => setModal(null)} onDone={refresh} />}
      <NewAppointmentModal open={modal === 'appointment'} onClose={() => setModal(null)} onCreated={refresh}
        initialPatient={{ id: p.id, first_name: p.first_name, last_name: p.last_name, second_last_name: p.second_last_name, es_menor: p.es_menor }}
        initialProfessionalId={p.equipo_tratante[0]?.profesionalId} />
    </>
  );
}

function Item({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <div className={wide ? 'sm:col-span-2' : ''}><dt className="text-slate-500">{label}</dt><dd className="text-slate-900">{children}</dd></div>;
}

function UpcomingAppointments({ patientId }: { patientId: string }) {
  const from = new Date(Date.now() - 30 * 86400_000).toISOString();
  const to = new Date(Date.now() + 31 * 86400_000).toISOString();
  const q = useQuery<Appointment[]>({ queryKey: ['patient-appointments', patientId],
    queryFn: () => api('/appointments', { query: { patientId, from, to } }) });
  const [open, setOpen] = useState<Appointment | null>(null);
  return (
    <Card title="Citas (último mes y próximo mes)">
      <AppointmentModal appointment={open} onClose={() => setOpen(null)} onChanged={() => q.refetch()} />
      {q.isLoading ? <Spinner /> : !q.data?.length ? <p className="text-sm text-slate-500">Sin citas en este periodo.</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {q.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <button type="button" className="text-left hover:text-teal-800 hover:underline" onClick={() => setOpen(a)}><span className="font-medium">{fmtDateTime(a.start)}</span> · {a.profesional} · {a.servicio} · {MODALITY[a.modality]}</button>
              <Badge tone={APPOINTMENT_STATUS[a.status].tone}>{APPOINTMENT_STATUS[a.status].label}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function StatusHistory({ patientId }: { patientId: string }) {
  const q = useQuery<{ id: string; disciplina: string | null; profesional: string | null; from_status: string | null; to_status: string;
    reason: string; changed_at: string; cambiado_por: string }[]>({
    queryKey: ['patient-history', patientId], queryFn: () => api(`/patients/${patientId}/status-history`) });
  return (
    <Card title="Historial de status">
      {q.isLoading ? <Spinner /> : !q.data?.length ? <Empty>Sin cambios registrados.</Empty> : (
        <ul className="space-y-2 text-sm">
          {q.data.map((h) => (
            <li key={h.id} className="flex gap-3">
              <span className="w-32 shrink-0 text-slate-400">{fmtDateTime(h.changed_at)}</span>
              <span>
                <span className="font-medium">{h.profesional ? `${h.profesional}: ` : 'Global: '}</span>
                {(PATIENT_STATUS[h.to_status] ?? ASSIGNMENT_STATUS[h.to_status])?.label ?? h.to_status}
                <span className="text-slate-500"> — {h.reason} ({h.cambiado_por})</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function useAction(onDone: () => void, onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try { await fn(); onDone(); onClose(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return { error, busy, run };
}

function StatusModal({ patient, onClose, onDone }: { patient: Patient; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState(patient.global_status);
  const [reason, setReason] = useState('');
  const { error, busy, run } = useAction(onDone, onClose);
  return (
    <Modal open onClose={onClose} title="Cambiar status del paciente"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={reason.trim().length < 3 || status === patient.global_status}
          onClick={() => run(() => api(`/patients/${patient.id}/status`, { method: 'POST', body: { status, reason } }))}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Nuevo status">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          {Object.entries(PATIENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </Field>
      {status === 'ALTA' && <Alert tone="amber">El alta global cierra todas las asignaciones: el equipo tratante conservará el expediente en solo lectura.</Alert>}
      <Field label="Motivo"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej. concluyó tratamiento" /></Field>
    </Modal>
  );
}

function AssignmentStatusModal({ assignment, onClose, onDone }: { assignment: Assignment; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState(assignment.status);
  const [reason, setReason] = useState('');
  const { error, busy, run } = useAction(onDone, onClose);
  return (
    <Modal open onClose={onClose} title={`Status con ${assignment.profesional}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={reason.trim().length < 3 || status === assignment.status}
          onClick={() => run(() => api(`/assignments/${assignment.id}/status`, { method: 'POST', body: { status, reason } }))}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Status de la atención">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          {Object.entries(ASSIGNMENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </Field>
      {(status === 'ALTA' || status === 'BAJA') && <Alert tone="amber">Se cerrará la asignación. El profesional conservará el expediente en solo lectura.</Alert>}
      <Field label="Motivo"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

function AssignModal({ patient, onClose, onDone }: { patient: Patient; onClose: () => void; onDone: () => void }) {
  const pros = useProfessionals();
  const [professionalId, setProfessionalId] = useState('');
  const { error, busy, run } = useAction(onDone, onClose);
  const assigned = new Set(patient.equipo_tratante.map((a) => a.profesionalId));
  return (
    <Modal open onClose={onClose} title="Asignar profesional"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!professionalId}
          onClick={() => run(() => api(`/patients/${patient.id}/assignments`, { method: 'POST', body: { professionalId } }))}>Asignar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Profesional">
        <Select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
          <option value="">Elige…</option>
          {pros.data?.filter((x) => !assigned.has(x.id)).map((x) => <option key={x.id} value={x.id}>{professionalName(x)} · {DISCIPLINE[x.discipline!]}</option>)}
        </Select>
      </Field>
    </Modal>
  );
}

function GuardianModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const [g, setG] = useState(emptyGuardian());
  const { error, busy, run } = useAction(onDone, onClose);
  return (
    <Modal open onClose={onClose} title="Agregar tutor" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} onClick={() => run(() => api(`/patients/${patientId}/guardians`, { method: 'POST', body: guardianBody(g) }))}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <GuardianFields value={g} onChange={setG} />
    </Modal>
  );
}

function ArchiveGuardian({ id, onDone }: { id: string; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600" aria-label="Quitar tutor"
        onClick={async () => {
          if (!confirm('¿Quitar a este tutor del expediente?')) return;
          try { await api(`/guardians/${id}`, { method: 'DELETE' }); onDone(); } catch (e) { setError(errorText(e)); }
        }}><Trash2 className="size-3.5" /></button>
      {error && <Modal open onClose={() => setError(null)} title="No se pudo quitar"><Alert>{error}</Alert></Modal>}
    </>
  );
}

function EditModal({ patient, onClose, onDone }: { patient: Patient; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<PatientDraft>({
    firstName: patient.first_name, lastName: patient.last_name, secondLastName: patient.second_last_name ?? '',
    preferredName: patient.preferred_name ?? '', birthDate: patient.birth_date?.slice(0, 10) ?? '', sex: patient.sex ?? '',
    genderIdentity: patient.gender_identity ?? '', curp: patient.curp ?? '', phone: patient.phone ?? '', email: patient.email ?? '',
    address: patient.address ?? '', emergencyContactName: patient.emergency_contact_name ?? '',
    emergencyContactPhone: patient.emergency_contact_phone ?? '', preferredChannel: patient.preferred_channel, adminNotes: patient.admin_notes ?? '',
  });
  const { error, busy, run } = useAction(onDone, onClose);
  return (
    <Modal open onClose={onClose} title="Editar datos administrativos" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} onClick={() => run(() => api(`/patients/${patient.id}`, { method: 'PATCH', body: patientBody(draft, 'update') }))}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <PatientFields value={draft} onChange={setDraft} />
    </Modal>
  );
}
