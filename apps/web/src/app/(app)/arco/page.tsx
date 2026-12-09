'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileDown, Plus } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan } from '@/lib/session';
import { fmtDateTime } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, ReviewMark, Select, Spinner, Table, Textarea } from '@/components/ui';
import { PatientPicker, type PatientOption } from '@/components/patient-picker';
import type { Tone } from '@/lib/labels';

interface Arco {
  id: string; folio: string; patient_id: string; paciente: string; bloqueado: boolean; sin_mensajes: boolean;
  right_kind: Right; requester_name: string; requester_relation: string; identity_document: string; channel: string; contact: string | null;
  description: string; received_on: string; response_due: string; status: 'RECIBIDA' | 'RESPONDIDA' | 'ATENDIDA';
  decision: 'PROCEDENTE' | 'PROCEDENTE_PARCIAL' | 'IMPROCEDENTE' | null; response: string | null; responded_at: string | null; respondio: string | null;
  execution_due: string | null; executed_at: string | null; execution_note: string | null; atendio: string | null; registro: string; created_at: string;
  nextDue: string | null; nextStep: 'RESPONDER' | 'HACER_EFECTIVA' | null; daysLeft: number | null;
}
type Right = 'ACCESO' | 'RECTIFICACION' | 'CANCELACION' | 'OPOSICION';

const RIGHTS: Record<Right, { label: string; hint: string; effect: string }> = {
  ACCESO: { label: 'Acceso', hint: 'Conocer qué datos personales tiene la clínica, para qué los usa y con quién los comparte.',
    effect: 'Descarga el informe de datos personales y entrégalo al titular. La información clínica se entrega como resumen clínico del profesional (NOM-004).' },
  RECTIFICACION: { label: 'Rectificación', hint: 'Corregir datos inexactos o incompletos (con documento que lo acredite).',
    effect: 'Corrige los datos en el expediente del paciente y anota aquí qué se cambió.' },
  CANCELACION: { label: 'Cancelación', hint: 'Que la clínica deje de tratar sus datos.',
    effect: 'Se bloquea el expediente: solo Dirección lo ve, se cancelan sus citas próximas y no se le agenda ni se le envían mensajes. Se conserva hasta 5 años después del último acto médico (NOM-004) y entonces puede suprimirse.' },
  OPOSICION: { label: 'Oposición', hint: 'Oponerse a un uso concreto de sus datos (por ejemplo, recibir mensajes).',
    effect: 'Se desactivan los mensajes automáticos (recordatorios) del paciente. Si se opone a otro uso, anótalo y atiéndelo a mano.' },
};
const DECISION: Record<string, { label: string; tone: Tone }> = {
  PROCEDENTE: { label: 'Procedente', tone: 'green' }, PROCEDENTE_PARCIAL: { label: 'Procedente en parte', tone: 'blue' }, IMPROCEDENTE: { label: 'Improcedente', tone: 'slate' },
};
const RELATION: Record<string, string> = { TITULAR: 'El titular', TUTOR: 'Madre, padre o tutor', REPRESENTANTE: 'Representante legal' };
const CHANNEL: Record<string, string> = { PRESENCIAL: 'En persona', CORREO: 'Correo electrónico', OTRO: 'Otro' };
const fmtDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' });

function Due({ r }: { r: Arco }) {
  if (r.status === 'ATENDIDA') return <Badge tone="green">Atendida</Badge>;
  if (!r.nextStep) return <Badge tone="slate">{DECISION[r.decision!]?.label}</Badge>;
  const d = r.daysLeft!;
  const step = r.nextStep === 'RESPONDER' ? 'Responder' : 'Hacer efectiva';
  return <span className="whitespace-nowrap">
    <Badge tone={d < 0 ? 'red' : d <= 5 ? 'amber' : 'slate'}>{d < 0 ? `${step}: vencida hace ${-d} d. háb.` : `${step}: ${d === 0 ? 'vence hoy' : `${d} d. háb.`}`}</Badge>
    <span className="ml-1 text-xs text-slate-500">{fmtDay(r.nextDue!)}</span></span>;
}

/** Derechos ARCO: Recepción registra; Dirección responde y hace efectiva cada solicitud. */
export default function ArcoPage() {
  const can = useCan();
  const resolve = can('arco:resolve');
  const [all, setAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery<Arco[]>({ queryKey: ['arco', all], queryFn: () => api('/arco', { query: { status: all ? 'todas' : 'abiertas' } }) });
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('id'); if (id) setOpen(id); }, []);
  const late = (q.data ?? []).filter((r) => r.daysLeft !== null && r.daysLeft < 0).length;
  return (
    <div className="space-y-5">
      <PageHeader title="Derechos ARCO" subtitle="Acceso, rectificación, cancelación y oposición de datos personales"
        actions={<Button onClick={() => setCreating(true)}><Plus className="size-4" />Registrar solicitud</Button>} />
      {late > 0 && <Alert>{late === 1 ? 'Una solicitud tiene' : `${late} solicitudes tienen`} el plazo vencido.</Alert>}
      <Card title={<span className="flex flex-wrap items-center gap-2">Solicitudes
        <span className="ml-auto inline-flex rounded-md border border-slate-200 p-0.5 text-sm">
          {[false, true].map((v) => <button key={String(v)} onClick={() => setAll(v)}
            className={`rounded px-2.5 py-1 ${all === v ? 'bg-teal-700 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{v ? 'Todas' : 'Abiertas'}</button>)}
        </span></span>}>
        {q.isLoading ? <Spinner /> : !q.data?.length ? <Empty>{all ? 'No hay solicitudes registradas.' : 'No hay solicitudes abiertas.'}</Empty> : (
          <Table head={['Folio', 'Paciente', 'Derecho', 'Recibida', 'Plazo', '']}>
            {q.data.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{r.folio}</td>
                <td className="px-3 py-2">{r.paciente}{r.bloqueado && <span className="ml-1"><Badge tone="red">Bloqueado</Badge></span>}
                  <p className="text-xs text-slate-500">Solicita: {r.requester_name}</p></td>
                <td className="px-3 py-2">{RIGHTS[r.right_kind].label}</td>
                <td className="whitespace-nowrap px-3 py-2">{fmtDay(r.received_on)}</td>
                <td className="px-3 py-2"><Due r={r} /></td>
                <td className="px-3 py-2 text-right"><Button size="sm" variant="secondary" onClick={() => setOpen(r.id)}>{resolve && r.nextStep ? 'Atender' : 'Ver'}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {resolve && <Retention />}
      <Card title={<span className="flex flex-wrap items-center gap-2">Plazos y reglas
        <ReviewMark who="el asesor legal" note="Confirmar los plazos y el procedimiento con la LFPDPPP vigente (2025), el aviso de privacidad de la clínica y la autoridad competente." /></span>}>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          <li>Responder en un máximo de <b>20 días hábiles</b> desde que se recibe; si procede, hacerla efectiva en los <b>15 días hábiles</b> siguientes.</li>
          <li>Antes de registrar, verifica la identidad del titular (o de su tutor o representante) con identificación oficial.</li>
          <li>El expediente clínico no se borra: la NOM-004 obliga a conservarlo 5 años desde el último acto médico. Una cancelación lo <b>bloquea</b>.</li>
          <li>Recepción registra; Dirección responde y hace efectiva cada solicitud. Todo queda en la bitácora.</li>
        </ul>
      </Card>
      {creating && <NewModal onClose={() => setCreating(false)} onDone={(id) => { q.refetch(); setOpen(id); }} />}
      {open && <DetailModal id={open} resolve={resolve} onClose={() => setOpen(null)} onChanged={() => q.refetch()} />}
    </div>
  );
}

type Retained = { id: string; paciente: string; blocked_at: string; retain_until: string | null; bloqueo: string | null;
  folio: string | null; vencido: boolean; diasRestantes: number | null };

/** «4.8 años» si faltan más de dos años; si no, meses (mínimo 1). */
const remaining = (days: number) => days > 730
  ? `${(days / 365.25).toFixed(1).replace(/\.0$/, '')} años`
  : `${Math.max(1, Math.ceil(days / 30.44))} ${Math.ceil(days / 30.44) > 1 ? 'meses' : 'mes'}`;

/** Expedientes bloqueados por cancelación y su fecha de conservación (NOM-004). Solo Dirección. */
function Retention() {
  const q = useQuery<Retained[]>({ queryKey: ['arco-retention'], queryFn: () => api('/arco/retention') });
  const due = (q.data ?? []).filter((r) => r.vencido).length;
  if (!q.isLoading && !q.data?.length) return null;
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">Expedientes bloqueados y su conservación
      <ReviewMark who="el asesor legal" note="Definir el procedimiento para suprimir un expediente bloqueado cuando vence su plazo de conservación (pendientes.md L3)." /></span>}>
      {q.isLoading ? <Spinner /> : (
        <div className="space-y-3">
          {due > 0 && <Alert tone="amber">{due === 1 ? 'Un expediente ya cumplió' : `${due} expedientes ya cumplieron`} su plazo de conservación.
            La supresión todavía no se hace desde el sistema: espera el procedimiento del asesor legal.</Alert>}
          <Table head={['Paciente', 'Bloqueado', 'Conservar hasta', 'Estado']}>
            {q.data!.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="px-3 py-2"><Link className="text-teal-800 underline-offset-2 hover:underline" href={`/pacientes/${r.id}`}>{r.paciente}</Link>
                  {r.folio && <p className="font-mono text-xs text-slate-500">{r.folio}</p>}</td>
                <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(r.blocked_at)}{r.bloqueo && <p className="text-xs text-slate-500">{r.bloqueo}</p>}</td>
                <td className="whitespace-nowrap px-3 py-2">{r.retain_until ? fmtDay(r.retain_until) : '—'}</td>
                <td className="px-3 py-2">{r.vencido ? <Badge tone="amber">Plazo cumplido</Badge>
                  : r.diasRestantes !== null ? <span className="text-slate-600">Faltan {remaining(r.diasRestantes)}</span> : '—'}</td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Card>
  );
}

function NewModal({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [patient, setPatient] = useState<PatientOption | null>(null);
  const [f, setF] = useState({ right: 'ACCESO' as Right, requesterName: '', requesterRelation: 'TITULAR', identityDocument: '', channel: 'PRESENCIAL',
    contact: '', description: '', receivedOn: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: Partial<typeof f>) => setF({ ...f, ...k });
  useEffect(() => {
    if (patient && f.requesterRelation === 'TITULAR') set({ requesterName: [patient.first_name, patient.last_name, patient.second_last_name].filter(Boolean).join(' ') });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient]);
  async function save() {
    if (!patient) return setError('Elige al paciente');
    setBusy(true); setError(null);
    try {
      const r = await api<{ id: string }>('/arco', { method: 'POST', body: { ...f, patientId: patient.id, receivedOn: f.receivedOn || undefined } });
      onClose(); onDone(r.id);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open wide onClose={onClose} title="Registrar solicitud ARCO"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Registrar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Paciente (titular de los datos)"><PatientPicker value={patient} onChange={setPatient} /></Field>
      <Field label="Derecho que ejerce" hint={RIGHTS[f.right].hint}>
        <Select value={f.right} onChange={(e) => set({ right: e.target.value as Right })}>
          {Object.entries(RIGHTS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Quién solicita"><Select value={f.requesterRelation} onChange={(e) => set({ requesterRelation: e.target.value })}>
          {Object.entries(RELATION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Nombre de quien solicita"><Input value={f.requesterName} maxLength={200} onChange={(e) => set({ requesterName: e.target.value })} /></Field>
        <Field label="Identificación con que se acreditó" hint="Por ejemplo: INE revisada en recepción; poder notarial."><Input value={f.identityDocument} maxLength={200} onChange={(e) => set({ identityDocument: e.target.value })} /></Field>
        <Field label="Medio por el que llegó"><Select value={f.channel} onChange={(e) => set({ channel: e.target.value })}>
          {Object.entries(CHANNEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Medio para responder" hint="Correo o domicilio que indicó."><Input value={f.contact} maxLength={200} onChange={(e) => set({ contact: e.target.value })} /></Field>
        <Field label="Fecha de recepción" hint="Vacío = hoy."><Input type="date" value={f.receivedOn} onChange={(e) => set({ receivedOn: e.target.value })} /></Field>
      </div>
      <Field label="Qué solicita" hint="Con sus palabras; en rectificación, qué dato y cuál es el correcto.">
        <Textarea rows={3} value={f.description} maxLength={4000} onChange={(e) => set({ description: e.target.value })} /></Field>
    </Modal>
  );
}

function DetailModal({ id, resolve, onClose, onChanged }: { id: string; resolve: boolean; onClose: () => void; onChanged: () => void }) {
  const q = useQuery<Arco>({ queryKey: ['arco-detail', id], queryFn: () => api(`/arco/${id}`) });
  const [decision, setDecision] = useState('PROCEDENTE');
  const [response, setResponse] = useState('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const r = q.data;
  async function act(path: string, body: unknown) {
    setBusy(true); setError(null);
    try { await api(`/arco/${id}/${path}`, { method: 'POST', body }); await q.refetch(); onChanged(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open wide onClose={onClose} title={r ? `Solicitud ${r.folio}` : 'Solicitud ARCO'}>
      {!r ? <Spinner /> : <>
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-semibold">{RIGHTS[r.right_kind].label} · {r.bloqueado
            ? <span>{r.paciente} <Badge tone="red">Expediente bloqueado</Badge></span>
            : <Link className="text-teal-800 hover:underline" href={`/pacientes/${r.patient_id}`}>{r.paciente}</Link>}</p>
          <Due r={r} />
        </div>
        <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-slate-500">Solicita</dt><dd>{r.requester_name} ({RELATION[r.requester_relation].toLowerCase()})</dd>
          <dt className="text-slate-500">Identificación</dt><dd>{r.identity_document}</dd>
          <dt className="text-slate-500">Recibida</dt><dd>{fmtDay(r.received_on)} · {CHANNEL[r.channel]} · registró {r.registro}</dd>
          {r.contact && <><dt className="text-slate-500">Responder a</dt><dd>{r.contact}</dd></>}
          <dt className="text-slate-500">Qué solicita</dt><dd className="whitespace-pre-line">{r.description}</dd>
        </dl>

        {r.status !== 'RECIBIDA' && <div className="rounded-md bg-slate-50 p-3 text-sm">
          <p className="font-medium">Respuesta: <Badge tone={DECISION[r.decision!].tone}>{DECISION[r.decision!].label}</Badge>
            <span className="ml-2 text-xs font-normal text-slate-500">{r.respondio} · {fmtDateTime(r.responded_at!)}</span></p>
          <p className="mt-1 whitespace-pre-line text-slate-700">{r.response}</p>
          {r.execution_due && r.status === 'RESPONDIDA' && <p className="mt-1 text-xs text-slate-500">Hacerla efectiva a más tardar el {fmtDay(r.execution_due)}.</p>}
        </div>}
        {r.status === 'ATENDIDA' && <div className="rounded-md bg-emerald-50 p-3 text-sm">
          <p className="font-medium text-emerald-900">Atendida <span className="ml-2 text-xs font-normal text-emerald-900/70">{r.atendio} · {fmtDateTime(r.executed_at!)}</span></p>
          <p className="mt-1 whitespace-pre-line text-slate-700">{r.execution_note}</p>
        </div>}

        {resolve && r.right_kind === 'ACCESO' && r.status !== 'RECIBIDA' && r.decision !== 'IMPROCEDENTE' && (
          <Button variant="secondary" onClick={() => window.open(`/api/arco/${r.id}/access-report.pdf`, '_blank', 'noopener')}>
            <FileDown className="size-4" />Informe de datos personales (PDF)</Button>)}

        {resolve && r.status === 'RECIBIDA' && <div className="space-y-3 border-t border-slate-100 pt-3">
          <p className="text-sm font-medium">Responder</p>
          <Field label="Decisión"><Select value={decision} onChange={(e) => setDecision(e.target.value)}>
            {Object.entries(DECISION).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select></Field>
          <Field label="Respuesta al titular" hint="Lo que se le comunica; si es improcedente o parcial, explica por qué y con qué fundamento.">
            <Textarea rows={4} value={response} maxLength={4000} onChange={(e) => setResponse(e.target.value)} /></Field>
          <div className="flex justify-end"><Button loading={busy} disabled={response.trim().length < 10} onClick={() => act('respond', { decision, response })}>Guardar respuesta</Button></div>
        </div>}

        {resolve && r.status === 'RESPONDIDA' && r.decision !== 'IMPROCEDENTE' && <div className="space-y-3 border-t border-slate-100 pt-3">
          <p className="text-sm font-medium">Hacer efectiva</p>
          <Alert tone={r.right_kind === 'CANCELACION' ? 'red' : 'amber'}>{RIGHTS[r.right_kind].effect}</Alert>
          {r.right_kind === 'RECTIFICACION' && <p className="text-sm"><Link className="text-teal-800 underline" href={`/pacientes/${r.patient_id}`}>Abrir el expediente para corregir</Link></p>}
          <Field label="Cómo se atendió" hint="Qué se entregó, corrigió o desactivó, y cómo se le comunicó al titular.">
            <Textarea rows={3} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            {r.right_kind === 'CANCELACION' ? 'Confirmo el bloqueo del expediente; no se puede deshacer' : 'Confirmo que la solicitud quedó atendida'}</label>
          <div className="flex justify-end"><Button variant={r.right_kind === 'CANCELACION' ? 'danger' : 'primary'} loading={busy}
            disabled={!confirm || note.trim().length < 5} onClick={() => act('execute', { note, confirm: true })}>Marcar como atendida</Button></div>
        </div>}
      </>}
    </Modal>
  );
}
