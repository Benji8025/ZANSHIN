'use client';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe } from '@/lib/session';
import { useProfessionals, useRooms, useServiceTypes, professionalName } from '@/lib/queries';
import { BLOCK_KIND, CONSENT_KIND, DISCIPLINE, LETTER_KIND, WEEKDAYS, fmtDateTime, toLocalInput } from '@/lib/labels';
import { InvoicingSettings } from '@/components/invoicing';
import { money } from '@/components/billing';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, PageHeader, Select, Spinner, Table, Textarea, cx } from '@/components/ui';

type Tab = 'horarios' | 'clinica' | 'consultorios' | 'servicios' | 'facturacion' | 'mensajes' | 'cartas' | 'consentimientos';

export default function SettingsPage() {
  const can = useCan();
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'horarios', label: 'Horarios y bloqueos', show: can('agenda:manage_all', 'agenda:manage_own') },
    { id: 'clinica', label: 'Datos de la clínica', show: can('settings:manage') },
    { id: 'consultorios', label: 'Consultorios', show: can('catalogs:manage') },
    { id: 'servicios', label: 'Servicios', show: can('catalogs:manage') },
    { id: 'facturacion', label: 'Facturación', show: can('settings:manage') },
    { id: 'mensajes', label: 'Mensajes', show: can('templates:manage') },
    { id: 'cartas', label: 'Plantillas de cartas', show: can('templates:manage') },
    { id: 'consentimientos', label: 'Consentimientos', show: can('templates:manage') },
  ];
  const visible = tabs.filter((t) => t.show);
  const [tab, setTab] = useState<Tab>(visible[0]?.id ?? 'horarios');
  return (
    <>
      <PageHeader title="Configuración" />
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {visible.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={cx('-mb-px border-b-2 px-3 py-2 text-sm font-medium', tab === t.id ? 'border-teal-700 text-teal-800' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'horarios' && <Schedules />}
      {tab === 'clinica' && <ClinicData />}
      {tab === 'consultorios' && <Rooms />}
      {tab === 'servicios' && <><Services />{can('settings:manage') && <div className="mt-4"><BillingSettings /></div>}</>}
      {tab === 'facturacion' && <InvoicingSettings />}
      {tab === 'mensajes' && <>{can('settings:manage') && <div className="mb-4"><AutoReminderSettings /></div>}<Templates /></>}
      {tab === 'cartas' && <LetterTemplates />}
      {tab === 'consentimientos' && <ConsentTemplates />}
    </>
  );
}

interface Slot { weekday: number; startTime: string; endTime: string; modality: string | null; roomId: string | null }

function Schedules() {
  const me = useMe();
  const can = useCan();
  const manageAll = can('agenda:manage_all');
  const pros = useProfessionals();
  const rooms = useRooms();
  const qc = useQueryClient();
  const [professionalId, setProfessionalId] = useState(manageAll ? '' : me.id);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const current = useQuery<{ weekday: number; start_time: string; end_time: string; modality: string | null; room_id: string | null }[]>({
    queryKey: ['schedules', professionalId], queryFn: () => api('/schedules', { query: { professionalId } }), enabled: !!professionalId,
  });
  useEffect(() => {
    setSlots((current.data ?? []).map((s) => ({ weekday: s.weekday, startTime: s.start_time, endTime: s.end_time, modality: s.modality, roomId: s.room_id })));
    setMsg(null);
  }, [current.data]);

  async function save() {
    setBusy(true); setMsg(null);
    try {
      await api(`/schedules/${professionalId}`, { method: 'PUT', body: { slots } });
      setMsg({ tone: 'green', text: 'Horario guardado. Aplica desde hoy; los horarios anteriores quedan en el historial.' });
      qc.invalidateQueries({ queryKey: ['schedules'] });
    } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); } finally { setBusy(false); }
  }
  const update = (i: number, patch: Partial<Slot>) => setSlots(slots.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <div className="space-y-4">
      {manageAll && (
        <Field label="Profesional" className="max-w-sm">
          <Select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value="">Elige…</option>
            {pros.data?.map((p) => <option key={p.id} value={p.id}>{professionalName(p)}</option>)}
          </Select>
        </Field>
      )}
      {professionalId && (
        <>
          <Card title="Horario semanal" actions={<Button size="sm" variant="secondary"
            onClick={() => setSlots([...slots, { weekday: 1, startTime: '09:00', endTime: '14:00', modality: null, roomId: null }])}><Plus className="size-4" />Agregar bloque</Button>}>
            {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
            {current.isLoading ? <Spinner /> : !slots.length ? <Empty>Sin horario configurado. Agrega bloques por día.</Empty> : (
              <Table head={['Día', 'Desde', 'Hasta', 'Modalidad', 'Consultorio', '']}>
                {[...slots.keys()].sort((a, b) => slots[a].weekday - slots[b].weekday || slots[a].startTime.localeCompare(slots[b].startTime)).map((i) => {
                  const s = slots[i];
                  return (
                    <tr key={i}>
                      <td className="px-2 py-1.5"><Select value={s.weekday} onChange={(e) => update(i, { weekday: Number(e.target.value) })}>
                        {WEEKDAYS.map((d, k) => <option key={k} value={k + 1}>{d}</option>)}</Select></td>
                      <td className="px-2 py-1.5"><Input type="time" step={900} value={s.startTime} onChange={(e) => update(i, { startTime: e.target.value })} /></td>
                      <td className="px-2 py-1.5"><Input type="time" step={900} value={s.endTime} onChange={(e) => update(i, { endTime: e.target.value })} /></td>
                      <td className="px-2 py-1.5"><Select value={s.modality ?? ''} onChange={(e) => update(i, { modality: e.target.value || null })}>
                        <option value="">Ambas</option><option value="PRESENCIAL">Presencial</option><option value="EN_LINEA">En línea</option></Select></td>
                      <td className="px-2 py-1.5"><Select value={s.roomId ?? ''} onChange={(e) => update(i, { roomId: e.target.value || null })}>
                        <option value="">—</option>{rooms.data?.filter((r) => r.active).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></td>
                      <td className="px-2 py-1.5"><Button size="sm" variant="ghost" aria-label="Quitar" onClick={() => setSlots(slots.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button></td>
                    </tr>
                  );
                })}
              </Table>
            )}
            <div className="mt-3 flex justify-end"><Button loading={busy} onClick={save}>Guardar horario</Button></div>
          </Card>
          <Blocks professionalId={professionalId} />
        </>
      )}
    </div>
  );
}

function Blocks({ professionalId }: { professionalId: string }) {
  const qc = useQueryClient();
  const from = new Date().toISOString();
  const to = new Date(Date.now() + 180 * 86400_000).toISOString();
  const blocks = useQuery<{ id: string; start: string; end: string; kind: string; reason: string | null }[]>({
    queryKey: ['blocks', professionalId], queryFn: () => api('/blocks', { query: { professionalId, from, to } }) });
  const [start, setStart] = useState(() => toLocalInput(new Date(new Date().setHours(9, 0, 0, 0))));
  const [end, setEnd] = useState(() => toLocalInput(new Date(new Date().setHours(14, 0, 0, 0))));
  const [kind, setKind] = useState('VACACIONES');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ tone: 'red' | 'amber'; text: string } | null>(null);

  async function add() {
    setMsg(null);
    try {
      const r = await api<{ citasEnConflicto: { start: string }[] }>('/blocks', { method: 'POST', body: {
        professionalId, start: new Date(start).toISOString(), end: new Date(end).toISOString(), kind, reason: reason || undefined } });
      if (r.citasEnConflicto.length) setMsg({ tone: 'amber', text: `Atención: hay ${r.citasEnConflicto.length} cita(s) dentro del bloqueo (${r.citasEnConflicto.map((c) => fmtDateTime(c.start)).join(', ')}). Reprográmalas o cancélalas desde la agenda.` });
      setReason('');
      qc.invalidateQueries({ queryKey: ['blocks', professionalId] });
    } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  }
  async function remove(id: string) {
    try { await api(`/blocks/${id}`, { method: 'DELETE' }); qc.invalidateQueries({ queryKey: ['blocks', professionalId] }); }
    catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  }

  return (
    <Card title="Bloqueos (vacaciones, descansos, capacitaciones)">
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="mb-4 grid gap-3 sm:grid-cols-5 sm:items-end">
        <Field label="Desde"><Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Tipo"><Select value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(BLOCK_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Motivo (opcional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Button onClick={add}><Plus className="size-4" />Agregar</Button>
      </div>
      {!blocks.data?.length ? <p className="text-sm text-slate-500">Sin bloqueos próximos.</p> : (
        <ul className="divide-y divide-slate-100 text-sm">
          {blocks.data.map((b) => (
            <li key={b.id} className="flex items-center justify-between py-2">
              <span><Badge>{BLOCK_KIND[b.kind]}</Badge> <span className="ml-1">{fmtDateTime(b.start)} → {fmtDateTime(b.end)}</span>
                {b.reason && <span className="text-slate-500"> · {b.reason}</span>}</span>
              <Button size="sm" variant="ghost" aria-label="Quitar bloqueo" onClick={() => remove(b.id)}><Trash2 className="size-4" /></Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

interface Clinic { name: string; legal_name: string | null; rfc: string | null; address: string | null; phone: string | null; email: string | null }

/** Encabezado de recetas y solicitudes de estudio. */
function ClinicData() {
  const qc = useQueryClient();
  const q = useQuery<Clinic>({ queryKey: ['clinic'], queryFn: () => api('/clinic') });
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const c = q.data;
  const d = draft ?? { name: c.name, legalName: c.legal_name ?? '', rfc: c.rfc ?? '', address: c.address ?? '', phone: c.phone ?? '', email: c.email ?? '' };
  const set = (k: string, v: string) => setDraft({ ...d, [k]: v });
  return (
    <Card title="Datos de la clínica">
      <form className="max-w-2xl space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setMsg(null);
        try { await api('/clinic', { method: 'PUT', body: d }); await qc.invalidateQueries({ queryKey: ['clinic'] }); setDraft(null);
          setMsg({ tone: 'green', text: 'Guardado. Las recetas nuevas llevarán estos datos; las ya emitidas conservan los suyos.' }); }
        catch (err) { setMsg({ tone: 'red', text: errorText(err) }); } finally { setBusy(false); } }}>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <p className="text-sm text-slate-600">Se imprimen en el encabezado de recetas y solicitudes de estudio.</p>
        <Field label="Nombre comercial"><Input value={d.name} onChange={(e) => set('name', e.target.value)} required /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Razón social"><Input value={d.legalName} onChange={(e) => set('legalName', e.target.value)} /></Field>
          <Field label="RFC" hint="Persona moral: 12 caracteres."><Input value={d.rfc} onChange={(e) => set('rfc', e.target.value.toUpperCase())} maxLength={13} /></Field>
        </div>
        <Field label="Domicilio"><Input value={d.address} onChange={(e) => set('address', e.target.value)} placeholder="Calle, número, colonia, alcaldía o municipio, C.P." /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Teléfono"><Input value={d.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
          <Field label="Correo"><Input type="email" value={d.email} onChange={(e) => set('email', e.target.value)} /></Field>
        </div>
        <Button loading={busy}>Guardar</Button>
      </form>
    </Card>
  );
}

function Rooms() {
  const qc = useQueryClient();
  const rooms = useRooms();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['rooms'] });
  return (
    <Card title="Consultorios">
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <form className="mb-4 flex gap-2" onSubmit={async (e) => { e.preventDefault(); setError(null);
        try { await api('/rooms', { method: 'POST', body: { name } }); setName(''); refresh(); } catch (err) { setError(errorText(err)); } }}>
        <Input placeholder="Nombre del consultorio" value={name} onChange={(e) => setName(e.target.value)} className="max-w-xs" required />
        <Button><Plus className="size-4" />Agregar</Button>
      </form>
      <ul className="divide-y divide-slate-100 text-sm">
        {rooms.data?.map((r) => (
          <li key={r.id} className="flex items-center justify-between py-2">
            <span className={r.active ? '' : 'text-slate-400 line-through'}>{r.name}</span>
            <Checkbox label="Activo" checked={r.active} onChange={async (active) => {
              try { await api(`/rooms/${r.id}`, { method: 'PATCH', body: { active } }); refresh(); } catch (err) { setError(errorText(err)); } }} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Services() {
  const qc = useQueryClient();
  const services = useServiceTypes();
  const [draft, setDraft] = useState({ name: '', discipline: 'PSICOLOGIA', durationMinutes: 50, isFirstVisit: false, priceMxn: '' });
  const [error, setError] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['service-types'] });
  return (
    <Card title="Tipos de servicio">
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <form className="mb-4 grid gap-3 sm:grid-cols-6 sm:items-end" onSubmit={async (e) => { e.preventDefault(); setError(null);
        try {
          await api('/service-types', { method: 'POST', body: { ...draft, priceMxn: draft.priceMxn ? Number(draft.priceMxn) : null } });
          setDraft({ ...draft, name: '', priceMxn: '' }); refresh();
        } catch (err) { setError(errorText(err)); } }}>
        <Field label="Nombre" className="sm:col-span-2"><Input required placeholder="Ej. Primera vez psicología" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Área"><Select value={draft.discipline} onChange={(e) => setDraft({ ...draft, discipline: e.target.value })}>
          <option value="PSICOLOGIA">Psicología</option><option value="PSIQUIATRIA">Psiquiatría</option></Select></Field>
        <Field label="Minutos"><Input type="number" min={10} max={240} step={5} value={draft.durationMinutes} onChange={(e) => setDraft({ ...draft, durationMinutes: Number(e.target.value) })} /></Field>
        <Field label="Precio (MXN)"><Input type="number" min={0} step="0.01" value={draft.priceMxn} onChange={(e) => setDraft({ ...draft, priceMxn: e.target.value })} /></Field>
        <Button><Plus className="size-4" />Agregar</Button>
        <div className="sm:col-span-6"><Checkbox label="Es de primera vez" checked={draft.isFirstVisit} onChange={(v) => setDraft({ ...draft, isFirstVisit: v })} /></div>
      </form>
      <Table head={['Servicio', 'Área', 'Duración', 'Precio', 'Activo']}>
        {services.data?.map((s) => (
          <tr key={s.id}>
            <td className="px-3 py-2">{s.name}{s.is_first_visit && <span className="ml-2"><Badge tone="amber">1ª vez</Badge></span>}</td>
            <td className="px-3 py-2">{DISCIPLINE[s.discipline]}</td>
            <td className="px-3 py-2">{s.duration_minutes} min</td>
            <td className="px-3 py-2"><PriceCell id={s.id} price={s.price_mxn} onSaved={refresh} onError={setError} /></td>
            <td className="px-3 py-2"><Checkbox label="" checked={s.active} onChange={async (active) => {
              try { await api(`/service-types/${s.id}`, { method: 'PATCH', body: { active } }); refresh(); } catch (err) { setError(errorText(err)); } }} /></td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

/** Precio editable en línea: es el que se carga al marcar «Asistió». Cambiarlo no altera cargos ya hechos. */
function PriceCell({ id, price, onSaved, onError }: { id: string; price: string | null; onSaved: () => void; onError: (e: string) => void }) {
  const [v, setV] = useState(price ? String(Number(price)) : '');
  useEffect(() => setV(price ? String(Number(price)) : ''), [price]);
  async function save() {
    const next = v === '' ? null : Number(v);
    if (next === (price === null ? null : Number(price))) return;
    try { await api(`/service-types/${id}`, { method: 'PATCH', body: { priceMxn: next } }); onSaved(); } catch (err) { onError(errorText(err)); }
  }
  return (
    <div className="relative w-32">
      <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-xs text-slate-500">$</span>
      <Input aria-label="Precio" type="number" min={0} step="0.01" className="pl-5 tabular-nums" placeholder="Sin precio" value={v}
        onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </div>
  );
}

function BillingSettings() {
  const q = useQuery<{ noShowFeePct: number; depositPct: number; paymentInstructions: string; cancelNoticeHours: number }>({ queryKey: ['billing-settings'], queryFn: () => api('/billing/settings') });
  const [draft, setDraft] = useState<{ pct: string; deposit: string; instructions: string; notice: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  if (!q.data) return null;
  const d = draft ?? { pct: String(q.data.noShowFeePct), deposit: String(q.data.depositPct), instructions: q.data.paymentInstructions, notice: String(q.data.cancelNoticeHours) };
  const set = (k: Partial<typeof d>) => setDraft({ ...d, ...k });
  const value = d.pct;
  return (
    <Card title="Cobros">
      <form className="space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setMsg(null);
        try {
          await api('/billing/settings', { method: 'PUT', body: { noShowFeePct: Number(d.pct), depositPct: Number(d.deposit), paymentInstructions: d.instructions, cancelNoticeHours: Number(d.notice) } });
          await q.refetch(); setDraft(null);
          setMsg({ tone: 'green', text: 'Guardado. Aplica a las citas e inasistencias de ahora en adelante.' });
        } catch (err) { setMsg({ tone: 'red', text: errorText(err) }); } }}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Cargo por inasistencia (% del precio del servicio)"
            hint="0 = no se cobra. 100 = la sesión completa. 150 = la sesión más 50 % de multa. Se carga al marcar la cita como «No asistió».">
            <Input type="number" min={0} max={200} step={5} className="w-32" value={value} onChange={(e) => set({ pct: e.target.value })} />
          </Field>
          {Number(value) > 0 && <p className="pb-2 text-sm text-slate-600">Ejemplo: una sesión de $1,000 sin asistir genera un cargo de
            {' '}{money(Math.round(1000 * Number(value)) / 100)}{Number(value) > 100 ? ` (sesión + ${Number(value) - 100} % de multa)` : ''}.</p>}
        </div>
        <Field label="Anticipo al confirmar (% del precio del servicio)"
          hint="Se pide al paciente al confirmar su cita. 0 = no se pide. No aplica si un paquete cubre la sesión.">
          <Input type="number" min={0} max={100} step={5} className="w-32" value={d.deposit} onChange={(e) => set({ deposit: e.target.value })} />
        </Field>
        <Field label="Aviso mínimo para cancelar (horas)"
          hint="Si el paciente cancela con al menos este aviso, el anticipo se abona a su siguiente cita. Con menos aviso se retiene solo el anticipo como multa, salvo urgencia o emergencia (a valoración de Recepción y Dirección). Si no asiste, se aplica al cargo de inasistencia.">
          <Input type="number" min={0} max={168} step={1} className="w-32" value={d.notice} onChange={(e) => set({ notice: e.target.value })} />
        </Field>
        <Field label="Datos para pagar el anticipo" hint="Aparecen en la página de confirmación del paciente y en el mensaje que copia Recepción. Por ejemplo: banco, CLABE y titular, o liga de pago con tarjeta.">
          <Textarea value={d.instructions} maxLength={1000} rows={3} onChange={(e) => set({ instructions: e.target.value })} />
        </Field>
        <Button>Guardar</Button>
      </form>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </Card>
  );
}

interface AutoSettings { enabled: boolean; hoursBefore: number; mode: 'simulado' | 'real'; channels: { WHATSAPP: boolean; EMAIL: boolean } }

function AutoReminderSettings() {
  const q = useQuery<AutoSettings>({ queryKey: ['reminder-settings'], queryFn: () => api('/reminders/settings') });
  const [draft, setDraft] = useState<{ enabled: boolean; hours: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  const d = draft ?? { enabled: q.data.enabled, hours: String(q.data.hoursBefore) };
  const ch = q.data.channels;
  async function runNow() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ queued: number; sent: number; failed: number }>('/reminders/run', { method: 'POST' });
      setMsg({ tone: 'green', text: `Listo: ${r.queued} nuevos en cola, ${r.sent} enviados, ${r.failed} fallidos.` });
    } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); } finally { setBusy(false); }
  }
  return (
    <Card title="Recordatorios automáticos">
      <p className="mb-3 text-sm text-slate-600">
        El sistema manda un recordatorio por WhatsApp o correo (según el canal preferido del paciente; a los menores, a sus tutores)
        con un enlace para confirmar o avisar que no podrá asistir. Si Recepción ya mandó uno a mano, no se repite.
      </p>
      <p className="mb-3 text-sm text-slate-700">
        Canales en el servidor: WhatsApp {ch.WHATSAPP ? '✓' : '✗'} · Correo {ch.EMAIL ? '✓' : '✗'}
        {q.data.mode === 'simulado' && <> · <strong>Modo de prueba</strong>: los mensajes no salen a internet.</>}
      </p>
      <form className="flex flex-wrap items-end gap-4" onSubmit={async (e) => {
        e.preventDefault(); setMsg(null); setBusy(true);
        try { await api('/reminders/settings', { method: 'PUT', body: { enabled: d.enabled, hoursBefore: Number(d.hours) } }); await q.refetch(); setDraft(null);
          setMsg({ tone: 'green', text: d.enabled ? 'Guardado. Los recordatorios saldrán solos.' : 'Guardado. Los recordatorios automáticos quedaron desactivados.' }); }
        catch (err) { setMsg({ tone: 'red', text: errorText(err) }); } finally { setBusy(false); } }}>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" className="size-4 accent-teal-700" checked={d.enabled} onChange={(e) => setDraft({ ...d, enabled: e.target.checked })} />
          Activar
        </label>
        <Field label="Horas antes de la cita" hint="Entre 2 y 72.">
          <Input type="number" min={2} max={72} className="w-28" value={d.hours} onChange={(e) => setDraft({ ...d, hours: e.target.value })} />
        </Field>
        <Button loading={busy}>Guardar</Button>
        {q.data.enabled && <Button type="button" variant="secondary" disabled={busy} onClick={runNow}>Revisar y enviar ahora</Button>}
      </form>
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </Card>
  );
}

function Templates() {
  const qc = useQueryClient();
  const templates = useQuery<{ id: string; code: string; channel: string; body: string; active: boolean }[]>({
    queryKey: ['message-templates'], queryFn: () => api('/message-templates') });
  return (
    <div className="space-y-4">
      <Alert tone="blue">
        Variables disponibles: {'{{destinatario}} {{paciente}} {{profesional}} {{fecha}} {{hora}} {{modalidad}} {{clinica}} {{enlace_confirmacion}}'}. El enlace solo se llena en los recordatorios automáticos; si no lo pones, se agrega al final.
        No incluyas información clínica en los mensajes.
      </Alert>
      {templates.isLoading ? <Spinner /> : templates.data?.map((t) => (
        <TemplateEditor key={t.id} template={t} onSaved={() => qc.invalidateQueries({ queryKey: ['message-templates'] })} />
      ))}
    </div>
  );
}

function TemplateEditor({ template, onSaved }: { template: { id: string; channel: string; body: string; active: boolean }; onSaved: () => void }) {
  const [body, setBody] = useState(template.body);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  return (
    <Card title={`Recordatorio de cita · ${template.channel === 'WHATSAPP' ? 'WhatsApp' : 'Correo'}`}>
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <Button size="sm" disabled={body === template.body} onClick={async () => {
          try { await api(`/message-templates/${template.id}`, { method: 'PUT', body: { body, active: template.active } }); setMsg({ tone: 'green', text: 'Guardado' }); onSaved(); }
          catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
        }}>Guardar</Button>
      </div>
    </Card>
  );
}


// --- Fase 4: plantillas de cartas y textos de consentimiento -------------------
function LetterTemplates() {
  const qc = useQueryClient();
  const q = useQuery<{ kind: string; title: string; body: string; updated_at: string }[]>({ queryKey: ['letter-templates'], queryFn: () => api('/letter-templates') });
  return (
    <div className="space-y-4">
      <Alert tone="blue">
        Variables: {'{{paciente}} {{clinica}} {{profesional}} {{tipo_atencion}} {{fecha_inicio}} {{sesiones}} {{ultima_sesion}} {{fecha_alta}} {{fecha}} {{destinatario}}'}.
        Se llenan con datos administrativos (citas y equipo tratante). El profesional revisa el texto antes de firmar; no pongas diagnósticos en la plantilla.
      </Alert>
      {q.isLoading ? <Spinner /> : q.data?.map((t) => <LetterTemplateEditor key={t.kind} t={t} onSaved={() => qc.invalidateQueries({ queryKey: ['letter-templates'] })} />)}
    </div>
  );
}

function LetterTemplateEditor({ t, onSaved }: { t: { kind: string; title: string; body: string }; onSaved: () => void }) {
  const [title, setTitle] = useState(t.title);
  const [body, setBody] = useState(t.body);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  return (
    <Card title={LETTER_KIND[t.kind] ?? t.kind}>
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Field label="Título"><Input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Textarea className="mt-2" rows={7} value={body} maxLength={8000} onChange={(e) => setBody(e.target.value)} />
      <div className="mt-2 flex justify-end">
        <Button size="sm" disabled={title === t.title && body === t.body} onClick={async () => {
          try { await api(`/letter-templates/${t.kind}`, { method: 'PUT', body: { title, body } }); setMsg({ tone: 'green', text: 'Guardado. Aplica a las cartas que se soliciten de aquí en adelante.' }); onSaved(); }
          catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
        }}>Guardar</Button>
      </div>
    </Card>
  );
}

interface ConsentTemplate { id: string; kind: string; version: number; title: string; body: string; active: boolean; created_at: string; creada_por: string | null; firmas: number }

function ConsentTemplates() {
  const qc = useQueryClient();
  const q = useQuery<ConsentTemplate[]>({ queryKey: ['consent-templates', 'todas'], queryFn: () => api('/consent-templates', { query: { todas: 1 } }) });
  return (
    <div className="space-y-4">
      <Alert tone="blue">
        Variables: {'{{firmante}} {{en_calidad}} {{paciente}} {{clinica}} {{razon_social}} {{domicilio}}'}. Un texto que ya se firmó nunca cambia:
        al guardar se crea una versión nueva y la anterior queda archivada junto con lo que se firmó con ella. Haz que lo revise tu asesor legal.
      </Alert>
      {q.isLoading ? <Spinner /> : Object.keys(CONSENT_KIND).map((k) => {
        const versions = (q.data ?? []).filter((t) => t.kind === k);
        const active = versions.find((t) => t.active);
        return active && <ConsentTemplateEditor key={`${k}-${active.version}`} t={active} older={versions.filter((v) => !v.active)}
          onSaved={() => qc.invalidateQueries({ queryKey: ['consent-templates'] })} />;
      })}
    </div>
  );
}

function ConsentTemplateEditor({ t, older, onSaved }: { t: ConsentTemplate; older: ConsentTemplate[]; onSaved: () => void }) {
  const [title, setTitle] = useState(t.title);
  const [body, setBody] = useState(t.body);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  return (
    <Card title={<span>{CONSENT_KIND[t.kind]} <span className="text-xs font-normal text-slate-500">versión {t.version} · firmada {t.firmas} {t.firmas === 1 ? 'vez' : 'veces'}</span></span>}>
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <Field label="Título"><Input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Textarea className="mt-2" rows={10} value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-xs text-slate-500">{older.length > 0 && `Versiones anteriores: ${older.map((o) => `v${o.version} (${o.firmas} firmas)`).join(', ')}`}</span>
        <Button size="sm" disabled={title === t.title && body === t.body} onClick={async () => {
          try { const r = await api<{ version: number }>(`/consent-templates/${t.kind}`, { method: 'POST', body: { title, body } });
            setMsg({ tone: 'green', text: `Se creó la versión ${r.version}.` }); onSaved(); }
          catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
        }}>Guardar como versión {t.version + 1}</Button>
      </div>
    </Card>
  );
}
