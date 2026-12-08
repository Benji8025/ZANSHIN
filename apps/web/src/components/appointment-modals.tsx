'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, errorText } from '@/lib/api';
import { useMe, useCan } from '@/lib/session';
import { useProfessionals, useRooms, useServiceTypes, professionalName } from '@/lib/queries';
import { APPOINTMENT_STATUS, MODALITY, REMINDER_STATUS, fmtDateLong, capFirst, fmtDateTime, fmtTime, localDate, toLocalInput } from '@/lib/labels';
import { Alert, Badge, Button, Field, Input, Modal, Select, Textarea } from './ui';
import { PatientPicker, type PatientOption } from './patient-picker';
import { PaymentModal, money } from './billing';

export interface Appointment {
  id: string; start: string; end: string; status: string; modality: string;
  patient_id: string; paciente: string; paciente_menor: boolean; professional_id: string; profesional: string;
  disciplina: string; color: string | null; service_type_id: string; servicio: string; room_id: string | null;
  consultorio: string | null; admin_notes: string | null; cancel_reason: string | null;
  ultimo_recordatorio: { status: string; enviado: string | null; canal: string } | null;
  video_sala?: boolean; video_enlace?: boolean;
  /** Solo para Recepción y Dirección. */
  anticipo?: { pct: number; requerido: number; pagado: number; paquete: boolean; aviso_horas: number } | null;
}

export function NewAppointmentModal({ open, onClose, onCreated, initialStart, initialProfessionalId, initialPatient, initialServiceId, initialModality, initialRoomId, title = 'Nueva cita' }: {
  open: boolean; onClose: () => void; onCreated: () => void;
  initialStart?: Date; initialProfessionalId?: string; initialPatient?: PatientOption | null;
  /** Para «Agendar siguiente cita»: mismo servicio, modalidad y consultorio que la sesión que terminó. */
  initialServiceId?: string; initialModality?: string; initialRoomId?: string | null; title?: string;
}) {
  const me = useMe();
  const can = useCan();
  const manageAll = can('agenda:manage_all');
  const pros = useProfessionals();
  const services = useServiceTypes();
  const rooms = useRooms();

  const [patient, setPatient] = useState<PatientOption | null>(null);
  const [professionalId, setProfessionalId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [modality, setModality] = useState<'PRESENCIAL' | 'EN_LINEA'>('PRESENCIAL');
  const [roomId, setRoomId] = useState('');
  const [start, setStart] = useState('');
  const [duration, setDuration] = useState<number | ''>('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPatient(initialPatient ?? null);
    setProfessionalId(manageAll ? (initialProfessionalId ?? '') : me.id);
    setServiceId(initialServiceId ?? ''); setRoomId(initialRoomId ?? ''); setNotes(''); setError(null); setOutside(false); setDuration('');
    setModality(initialModality === 'EN_LINEA' ? 'EN_LINEA' : 'PRESENCIAL');
    const d = initialStart ?? (() => { const x = new Date(); x.setMinutes(0, 0, 0); x.setHours(x.getHours() + 1); return x; })();
    setStart(toLocalInput(d));
  }, [open, initialStart, initialProfessionalId, initialPatient, initialServiceId, initialModality, initialRoomId, manageAll, me.id]);

  const professional = pros.data?.find((p) => p.id === professionalId);
  const serviceOptions = useMemo(() => (services.data ?? []).filter((s) => s.active && (!professional || s.discipline === professional.discipline)),
    [services.data, professional]);
  useEffect(() => {
    if (serviceOptions.length && !serviceOptions.some((s) => s.id === serviceId)) setServiceId(serviceOptions[0].id);
  }, [serviceOptions, serviceId]);
  const service = services.data?.find((s) => s.id === serviceId);

  const day = start.slice(0, 10);
  const slots = useQuery<{ start: string; modality: string | null; room_id: string | null }[]>({
    queryKey: ['availability', professionalId, day, serviceId],
    queryFn: () => api('/availability', { query: { professionalId, date: day, serviceTypeId: serviceId } }),
    enabled: open && !!professionalId && !!serviceId && !!day,
  });

  async function submit(force = false) {
    if (!patient) return setError('Elige un paciente');
    setBusy(true); setError(null);
    try {
      await api('/appointments', { method: 'POST', body: {
        patientId: patient.id, professionalId, serviceTypeId: serviceId, start: new Date(start).toISOString(),
        durationMinutes: duration || undefined, modality, roomId: modality === 'PRESENCIAL' ? roomId || null : null,
        adminNotes: notes || undefined, allowOutsideSchedule: force,
      } });
      onCreated(); onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'FUERA_DE_HORARIO') setOutside(true);
      else setError(errorText(e));
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title={title} wide
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} onClick={() => submit(false)}>Agendar</Button>
      </>}>
      {error && <Alert>{error}</Alert>}
      {outside && (
        <Alert tone="amber">
          La cita queda fuera del horario laboral del profesional o en un bloqueo.
          <Button size="sm" variant="secondary" className="ml-2" loading={busy} onClick={() => submit(true)}>Agendar de todos modos</Button>
        </Alert>
      )}
      <Field label="Paciente"><PatientPicker value={patient} onChange={setPatient} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Profesional">
          <Select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)} disabled={!manageAll}>
            <option value="">Elige…</option>
            {pros.data?.map((p) => <option key={p.id} value={p.id}>{professionalName(p)}</option>)}
          </Select>
        </Field>
        <Field label="Servicio">
          <Select value={serviceId} onChange={(e) => setServiceId(e.target.value)} disabled={!professionalId}>
            {!serviceOptions.length && <option value="">No hay servicios para esta disciplina</option>}
            {serviceOptions.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.duration_minutes} min</option>)}
          </Select>
        </Field>
        <Field label="Modalidad">
          <Select value={modality} onChange={(e) => setModality(e.target.value as typeof modality)}>
            <option value="PRESENCIAL">Presencial</option><option value="EN_LINEA">En línea</option>
          </Select>
        </Field>
        {modality === 'PRESENCIAL' && (
          <Field label="Consultorio">
            <Select value={roomId} onChange={(e) => setRoomId(e.target.value)} required>
              <option value="">Elige…</option>
              {rooms.data?.filter((r) => r.active).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Inicio"><Input type="datetime-local" value={start} step={3600} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Duración (min)" hint={service ? `Por defecto ${service.duration_minutes} min` : undefined}>
          <Input type="number" min={10} max={240} step={5} placeholder={service ? String(service.duration_minutes) : ''}
            value={duration} onChange={(e) => setDuration(e.target.value ? Number(e.target.value) : '')} />
        </Field>
      </div>
      {professionalId && serviceId && (
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700">Horarios libres el {day ? fmtDateLong(`${day}T12:00:00`) : ''}</p>
          {slots.isLoading ? <p className="text-sm text-slate-500">Buscando…</p>
            : !slots.data?.length ? <p className="text-sm text-slate-500">Sin horarios libres ese día.</p>
            : <div className="flex flex-wrap gap-1.5">
                {slots.data.map((s) => (
                  <button key={s.start} type="button"
                    onClick={() => { setStart(toLocalInput(new Date(s.start))); if (s.modality) setModality(s.modality as typeof modality); if (s.room_id) setRoomId(s.room_id); }}
                    className={`rounded-md border px-2 py-1 text-xs ${toLocalInput(new Date(s.start)) === start ? 'border-teal-700 bg-teal-700 text-white' : 'border-slate-300 hover:bg-slate-50'}`}>
                    {fmtTime(s.start)}
                  </button>
                ))}
              </div>}
        </div>
      )}
      <Field label="Notas administrativas" hint="Solo datos administrativos (pagos, logística). Nunca información clínica.">
        <Textarea value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </Modal>
  );
}

export function AppointmentModal({ appointment, onClose, onChanged }: { appointment: Appointment | null; onClose: () => void; onChanged: () => void }) {
  const can = useCan();
  const [reason, setReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const history = useQuery<{ from_status: string | null; to_status: string; reason: string | null; changed_at: string; cambiado_por: string }[]>({
    queryKey: ['appointment-history', appointment?.id],
    queryFn: () => api(`/appointments/${appointment!.id}/history`),
    enabled: !!appointment,
  });
  const [next, setNext] = useState(false);
  const [keepDeposit, setKeepDeposit] = useState(false);
  useEffect(() => { setReason(''); setCancelling(false); setError(null); setNext(false); setKeepDeposit(false); }, [appointment?.id]);
  // Memorizados: el formulario de la cita nueva se reinicia cuando cambian.
  const nextPatient = useMemo<PatientOption | null>(() => appointment && { id: appointment.patient_id, first_name: appointment.paciente, last_name: '' },
    [appointment]);
  const nextStart = useMemo(() => { if (!appointment) return undefined; const d = new Date(appointment.start); d.setDate(d.getDate() + 7); return d; }, [appointment]);
  if (!appointment) return null;
  const a = appointment;
  if (next) {
    return <NewAppointmentModal open onClose={() => { setNext(false); onClose(); }} onCreated={onChanged}
      initialStart={nextStart} initialProfessionalId={a.professional_id} initialPatient={nextPatient} title="Agendar siguiente cita"
      initialServiceId={a.service_type_id} initialModality={a.modality} initialRoomId={a.room_id} />;
  }
  const active = ['PROGRAMADA', 'CONFIRMADA'].includes(a.status);

  const paidDeposit = a.anticipo?.pagado ?? 0;
  const lateCancel = !!a.anticipo && new Date(a.start).getTime() - Date.now() < a.anticipo.aviso_horas * 3600_000;
  async function setStatus(status: string, r?: string) {
    setBusy(status); setError(null);
    try {
      await api(`/appointments/${a.id}/status`, { method: 'POST', body: { status, reason: r || undefined,
        ...(status === 'CANCELO' && lateCancel && keepDeposit ? { keepDeposit: true } : {}) } });
      onChanged(); onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }

  const st = APPOINTMENT_STATUS[a.status];
  return (
    <Modal open onClose={onClose} title="Detalle de la cita">
      {error && <Alert>{error}</Alert>}
      <div className="flex items-start justify-between gap-3">
        <div>
          {can('patients:read_all', 'patients:read_assigned')
            ? <Link href={`/pacientes/${a.patient_id}`} className="text-base font-semibold text-teal-800 hover:underline">{a.paciente}</Link>
            : <p className="text-base font-semibold">{a.paciente}</p>}
          {a.paciente_menor && <span className="ml-2 text-xs text-slate-500">(menor de edad)</span>}
          <p className="text-sm text-slate-600">{a.profesional} · {a.servicio}</p>
        </div>
        <Badge tone={st.tone}>{st.label}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-slate-500">Fecha</dt><dd>{capFirst(fmtDateLong(a.start))}</dd>
        <dt className="text-slate-500">Horario</dt><dd>{fmtTime(a.start)} – {fmtTime(a.end)}</dd>
        <dt className="text-slate-500">Modalidad</dt><dd>{MODALITY[a.modality]}{a.consultorio ? ` · ${a.consultorio}` : ''}</dd>
        <dt className="text-slate-500">Recordatorio</dt>
        <dd>{a.ultimo_recordatorio ? <Badge tone={REMINDER_STATUS[a.ultimo_recordatorio.status].tone}>{REMINDER_STATUS[a.ultimo_recordatorio.status].label}</Badge> : <span className="text-slate-400">No enviado</span>}</dd>
        {a.admin_notes && <><dt className="text-slate-500">Notas</dt><dd>{a.admin_notes}</dd></>}
        {a.cancel_reason && <><dt className="text-slate-500">Motivo de cancelación</dt><dd>{a.cancel_reason}</dd></>}
      </dl>

      {active && a.anticipo && <DepositBox a={a} onDone={() => { onChanged(); onClose(); }} />}
      {a.modality === 'EN_LINEA' && ['PROGRAMADA', 'CONFIRMADA', 'ASISTIO'].includes(a.status) && <VideoActions a={a} onChanged={onChanged} />}
      {active && (
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {a.status === 'PROGRAMADA' && <Button size="sm" variant="secondary" loading={busy === 'CONFIRMADA'} onClick={() => setStatus('CONFIRMADA')}>Confirmar</Button>}
          <Button size="sm" loading={busy === 'ASISTIO'} onClick={() => setStatus('ASISTIO')}>Asistió</Button>
          <Button size="sm" variant="secondary" loading={busy === 'NO_ASISTIO'} onClick={() => setStatus('NO_ASISTIO')}>No asistió</Button>
          <Button size="sm" variant="danger" onClick={() => setCancelling(true)}>Cancelar cita</Button>
        </div>
      )}
      {(a.status === 'ASISTIO' || a.status === 'NO_ASISTIO') && (
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          {a.status === 'ASISTIO' && can('agenda:manage_all', 'agenda:manage_own') &&
            <Button size="sm" onClick={() => setNext(true)}>Agendar siguiente cita</Button>}
          <Button size="sm" variant="ghost" loading={!!busy} onClick={() => setStatus(a.status === 'ASISTIO' ? 'NO_ASISTIO' : 'ASISTIO', 'Corrección')}>
            Corregir a “{a.status === 'ASISTIO' ? 'No asistió' : 'Asistió'}”
          </Button>
        </div>
      )}
      {cancelling && (
        <div className="space-y-2 rounded-md bg-red-50 p-3">
          <Field label="Motivo de la cancelación"><Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {paidDeposit > 0 && (lateCancel ? (
            <div className="space-y-1 text-sm text-red-900">
              <p>Faltan menos de {a.anticipo!.aviso_horas} h: el anticipo de {money(paidDeposit)} <b>se retiene como multa</b>.</p>
              <label className="flex items-center gap-2"><input type="checkbox" checked={keepDeposit} onChange={(e) => setKeepDeposit(e.target.checked)} />
                Urgencia o emergencia (a valoración de Recepción y Dirección) o canceló la clínica: abonar el anticipo a la siguiente cita</label>
            </div>
          ) : <p className="text-sm text-slate-700">Avisó con tiempo: el anticipo de {money(paidDeposit)} se abona a su siguiente cita.</p>)}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" onClick={() => setCancelling(false)}>Volver</Button>
            <Button size="sm" variant="danger" disabled={reason.trim().length < 3} loading={busy === 'CANCELO'} onClick={() => setStatus('CANCELO', reason)}>Confirmar cancelación</Button>
          </div>
        </div>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer text-slate-600">Historial de la cita</summary>
        <ul className="mt-2 space-y-1">
          {history.data?.map((h, i) => (
            <li key={i} className="text-slate-600">
              <span className="text-slate-400">{fmtDateTime(h.changed_at)}</span> · {APPOINTMENT_STATUS[h.to_status]?.label}
              {h.reason ? ` — ${h.reason}` : ''} <span className="text-slate-400">({h.cambiado_por})</span>
            </li>
          ))}
        </ul>
      </details>
    </Modal>
  );
}

/** Anticipo: al confirmar se pide al paciente al menos el % configurado (50 % por defecto). */
function DepositBox({ a, onDone }: { a: Appointment; onDone: () => void }) {
  const d = a.anticipo!;
  const [paying, setPaying] = useState(false);
  const [copied, setCopied] = useState(false);
  const account = useQuery<{ balance: number }>({ queryKey: ['account', a.patient_id], queryFn: () => api(`/patients/${a.patient_id}/account`), enabled: paying });
  const settings = useQuery<{ paymentInstructions: string }>({ queryKey: ['billing-settings'], queryFn: () => api('/billing/settings') });
  if (d.paquete) return <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">Anticipo: no aplica, la sesión la cubre un paquete.</p>;
  if (!(d.requerido > 0)) return null;
  const missing = Math.max(0, d.requerido - d.pagado);
  const label = `del ${fmtDateTime(a.start)} (${a.servicio})`;
  const message = [
    `Hola, ${a.paciente.split(' ')[0]}. Para confirmar tu cita ${label} con ${a.profesional}, te pedimos un anticipo de ${money(missing)} (${d.pct} % de la sesión).`,
    settings.data?.paymentInstructions || '',
    `Si necesitas cancelar, avísanos con al menos ${d.aviso_horas} h de anticipación y el anticipo se abona a tu siguiente cita; si no asistes o cancelas con menos tiempo, se aplica como multa.`,
    'Gracias.',
  ].filter(Boolean).join('\n\n');
  return (
    <div className={`space-y-2 rounded-md p-3 ${missing > 0 ? 'bg-amber-50' : 'bg-emerald-50'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-800">Anticipo ({d.pct} %): {money(d.pagado)} de {money(d.requerido)}</p>
        <Badge tone={missing > 0 ? 'amber' : 'green'}>{missing > 0 ? `Faltan ${money(missing)}` : 'Cubierto'}</Badge>
      </div>
      {missing > 0 && <>
        <p className="text-xs text-slate-600">{a.status === 'PROGRAMADA' ? 'Al confirmar la cita, pide al paciente el anticipo; de preferencia por transferencia o tarjeta.' : 'La cita está confirmada pero el anticipo no está completo.'}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setPaying(true)}>Registrar anticipo</Button>
          <Button size="sm" variant="secondary" onClick={async () => { await navigator.clipboard.writeText(message); setCopied(true); }}>
            {copied ? 'Mensaje copiado' : 'Copiar mensaje para el paciente'}</Button>
        </div>
      </>}
      {paying && account.data && <PaymentModal patientId={a.patient_id} balance={account.data.balance}
        deposit={{ appointmentId: a.id, amount: missing, label }} onClose={() => setPaying(false)} onDone={onDone} />}
    </div>
  );
}

/** Videollamada: el profesional de la cita entra; Recepción o el profesional generan el enlace del paciente. */
function VideoActions({ a, onChanged }: { a: Appointment; onChanged: () => void }) {
  const me = useMe();
  const can = useCan();
  const own = me.id === a.professional_id;
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!own && !can('agenda:manage_all')) return null;
  async function generate() {
    setBusy(true); setError(null); setCopied(false);
    try { setLink((await api<{ url: string }>(`/appointments/${a.id}/video/guest-link`, { method: 'POST' })).url); onChanged(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-2 rounded-md bg-sky-50 p-3">
      <p className="text-sm font-medium text-sky-900">Videollamada</p>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-2">
        {own && can('video:host') && <Button size="sm" onClick={() => window.open(`/videollamada/${a.id}`, '_blank', 'noopener')}>Entrar a la videollamada</Button>}
        <Button size="sm" variant="secondary" loading={busy} onClick={generate}>{a.video_enlace || link ? 'Generar enlace nuevo' : 'Enlace para el paciente'}</Button>
      </div>
      {link && <div className="flex gap-2">
        <Input readOnly value={link} aria-label="Enlace del paciente" onFocus={(e) => e.target.select()} className="font-mono text-xs" />
        <Button size="sm" variant="secondary" onClick={async () => { await navigator.clipboard.writeText(link); setCopied(true); }}>{copied ? 'Copiado' : 'Copiar'}</Button>
      </div>}
      <p className="text-xs text-sky-900/70">
        {link ? 'Envíalo solo al paciente o a su tutor. Es personal y deja de servir si generas otro.'
          : a.video_enlace ? 'Ya se generó un enlace. Generar uno nuevo invalida el anterior.' : 'El paciente entra sin cuenta y espera en la sala de espera hasta que el profesional lo admita.'}
      </p>
    </div>
  );
}

export { localDate };
