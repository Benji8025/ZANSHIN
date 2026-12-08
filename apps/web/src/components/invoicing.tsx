'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Ban, FileCode2, FileText, Mail, Plus, RefreshCw, Replace, Stamp } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan } from '@/lib/session';
import { fmtDateTime } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, Table, Textarea, cx } from '@/components/ui';
import { PAYMENT_METHOD, money } from '@/components/billing';

/** Catálogos del SAT que usa la clínica (iguales a los de la API). */
export const REGIMES: Record<string, { label: string; pf: boolean; pm: boolean }> = {
  '601': { label: 'General de Ley Personas Morales', pf: false, pm: true },
  '603': { label: 'Personas Morales con Fines no Lucrativos', pf: false, pm: true },
  '605': { label: 'Sueldos y Salarios e Ingresos Asimilados a Salarios', pf: true, pm: false },
  '606': { label: 'Arrendamiento', pf: true, pm: false },
  '607': { label: 'Enajenación o Adquisición de Bienes', pf: true, pm: false },
  '608': { label: 'Demás ingresos', pf: true, pm: false },
  '611': { label: 'Ingresos por Dividendos', pf: true, pm: false },
  '612': { label: 'Personas Físicas con Actividades Empresariales y Profesionales', pf: true, pm: false },
  '614': { label: 'Ingresos por intereses', pf: true, pm: false },
  '615': { label: 'Ingresos por obtención de premios', pf: true, pm: false },
  '616': { label: 'Sin obligaciones fiscales', pf: true, pm: false },
  '620': { label: 'Sociedades Cooperativas de Producción', pf: false, pm: true },
  '621': { label: 'Incorporación Fiscal', pf: true, pm: false },
  '622': { label: 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras', pf: false, pm: true },
  '623': { label: 'Opcional para Grupos de Sociedades', pf: false, pm: true },
  '624': { label: 'Coordinados', pf: false, pm: true },
  '625': { label: 'Ingresos a través de Plataformas Tecnológicas', pf: true, pm: false },
  '626': { label: 'Régimen Simplificado de Confianza (RESICO)', pf: true, pm: true },
};
export const CFDI_USES: Record<string, string> = {
  D01: 'D01 · Honorarios médicos, dentales y gastos hospitalarios',
  G03: 'G03 · Gastos en general',
  S01: 'S01 · Sin efectos fiscales',
};
const STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'red' }> = {
  VIGENTE: { label: 'Vigente', tone: 'green' },
  CANCELACION_PENDIENTE: { label: 'Cancelación pendiente', tone: 'amber' },
  CANCELADA: { label: 'Cancelada', tone: 'red' },
};
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

interface Profile { id: string; rfc: string; legal_name: string; tax_regime: string; zip: string; cfdi_use: string; email: string | null }
export interface Invoice {
  id: string; kind: 'PACIENTE' | 'GLOBAL'; series: string; folio: string; uuid: string; status: string; issued_at: string; total: number;
  iva: number; simulated: boolean; receiver_rfc: string; receiver_name: string; periodo: string | null; emailed_at: string | null;
  cancel_motive: string | null; cancel_reason: string | null; cancel_error: string | null; replaced_by_id: string | null; replaces_id: string | null;
  payments: string | null; paciente: string | null; emitio: string;
}
interface PayRow { id: string; folio: string; amount: number; method: string; received_at: string; invoiceable: boolean; blocker: string | null }
interface PatientInvoicing { profiles: Profile[]; invoices: Invoice[]; payments: PayRow[] }

const open = (id: string, kind: 'pdf' | 'xml') => window.open(`/api/invoices/${id}/${kind}`, '_blank', 'noopener');

/** Facturación del paciente, debajo de su cuenta (Recepción y Dirección). */
export function InvoicingSection({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const q = useQuery<PatientInvoicing>({ queryKey: ['invoicing', patientId], queryFn: () => api(`/patients/${patientId}/invoicing`) });
  const settings = useQuery<{ ready: boolean; mode: string }>({ queryKey: ['invoicing-settings'], queryFn: () => api('/invoicing/settings') });
  const [modal, setModal] = useState<null | 'profile' | { issue: PayRow } | { replace: Invoice } | { cancel: Invoice } | { email: Invoice }>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['invoicing', patientId] }); qc.invalidateQueries({ queryKey: ['account', patientId] });
    qc.invalidateQueries({ queryKey: ['invoices'] }); };
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <Alert>{errorText(q.error)}</Alert>;
  const d = q.data;
  const pending = d.payments.filter((p) => !p.blocker?.startsWith('Ya está'));
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'green', text: ok }); refresh(); } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  };

  return (
    <div className="space-y-4">
      <h2 className="text-base font-semibold text-slate-900">Facturación</h2>
      {settings.data && !settings.data.ready && <Alert tone="amber">Faltan los datos fiscales de la clínica: Dirección los captura en Configuración → Facturación.</Alert>}
      {settings.data?.mode === 'simulado' && <Alert tone="blue">Modo de prueba: las facturas no se timbran ante el SAT y no tienen validez fiscal.</Alert>}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <Card title="Datos fiscales" actions={<Button size="sm" variant="secondary" onClick={() => setModal('profile')}><Plus className="size-4" />Agregar</Button>}>
        {!d.profiles.length ? <Empty>Sin datos fiscales. Captúralos tal como aparecen en la Constancia de Situación Fiscal.</Empty> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {d.profiles.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p className="font-medium text-slate-800">{p.legal_name} <span className="font-mono text-xs text-slate-500">{p.rfc}</span></p>
                  <p className="text-xs text-slate-500">Régimen {p.tax_regime} · C.P. {p.zip} · {CFDI_USES[p.cfdi_use]}{p.email ? ` · ${p.email}` : ''}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => act(() => api(`/tax-profiles/${p.id}/archive`, { method: 'POST' }), 'Datos fiscales archivados')}>
                  <Archive className="size-4" />Archivar</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Pagos por facturar">
        {!pending.length ? <Empty>No hay pagos sin factura.</Empty> : (
          <Table head={['Recibo', 'Fecha', 'Forma de pago', 'Importe', '']}>
            {pending.map((p) => (
              <tr key={p.id}>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.folio}</td>
                <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.received_at)}</td>
                <td className="px-3 py-2">{PAYMENT_METHOD[p.method]}</td>
                <td className="px-3 py-2 tabular-nums">{money(p.amount)}</td>
                <td className="px-3 py-2 text-right">
                  {p.invoiceable
                    ? <Button size="sm" disabled={!d.profiles.length || !settings.data?.ready} title={d.profiles.length ? '' : 'Primero agrega datos fiscales'}
                        onClick={() => setModal({ issue: p })}><Stamp className="size-4" />Facturar</Button>
                    : <span className="text-xs text-slate-500">{p.blocker}</span>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title="Facturas">
        <InvoiceTable invoices={d.invoices} onAction={(kind, inv) => {
          if (kind === 'refresh') return act(() => api(`/invoices/${inv.id}/refresh`, { method: 'POST' }), 'Estado actualizado');
          if (kind === 'retry') return act(() => api(`/invoices/${inv.id}/cancel`, { method: 'POST', body: { reason: inv.cancel_reason ?? 'Sustituida por corrección de datos' } }), 'Cancelación enviada');
          setModal({ [kind]: inv } as any);
        }} />
      </Card>

      {modal === 'profile' && <ProfileModal patientId={patientId} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'issue' in modal &&
        <IssueModal payment={modal.issue} profiles={d.profiles} onClose={() => setModal(null)} onDone={(t) => { refresh(); setMsg({ tone: 'green', text: t }); }} />}
      {modal && typeof modal === 'object' && 'replace' in modal &&
        <ReplaceModal invoice={modal.replace} profiles={d.profiles} onClose={() => setModal(null)} onDone={(t) => { refresh(); setMsg({ tone: 'green', text: t }); }} />}
      {modal && typeof modal === 'object' && 'cancel' in modal &&
        <CancelModal invoice={modal.cancel} onClose={() => setModal(null)} onDone={(t) => { refresh(); setMsg({ tone: 'green', text: t }); }} />}
      {modal && typeof modal === 'object' && 'email' in modal &&
        <EmailModal invoice={modal.email} profiles={d.profiles} onClose={() => setModal(null)} onDone={(t) => { refresh(); setMsg({ tone: 'green', text: t }); }} />}
    </div>
  );
}

type Action = 'replace' | 'cancel' | 'email' | 'refresh' | 'retry';

export function InvoiceTable({ invoices, onAction, showPatient }: { invoices: Invoice[]; onAction: (a: Action, inv: Invoice) => void; showPatient?: boolean }) {
  const can = useCan();
  if (!invoices.length) return <Empty>Sin facturas.</Empty>;
  return (
    <Table head={['Folio', 'Fecha', showPatient ? 'Paciente / receptor' : 'Receptor', 'Recibos', 'Total', 'Estado', '']}>
      {invoices.map((i) => {
        const manage = i.kind === 'PACIENTE' || can('invoices:global');
        return (
          <tr key={i.id} className={cx(i.status === 'CANCELADA' && 'text-slate-400')}>
            <td className="whitespace-nowrap px-3 py-2">
              <span className="font-mono text-xs">{i.series}-{i.folio}</span>
              {i.kind === 'GLOBAL' && <span className="ml-1"><Badge tone="blue">Global {i.periodo}</Badge></span>}
              {i.simulated && <span className="ml-1"><Badge tone="amber">Prueba</Badge></span>}
            </td>
            <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(i.issued_at)}<p className="text-xs text-slate-500">{i.emitio}</p></td>
            <td className="px-3 py-2">
              {showPatient && i.paciente && <p className="font-medium text-slate-800">{i.paciente}</p>}
              <p className={cx(showPatient && i.paciente && 'text-xs text-slate-500')}>{i.receiver_name} <span className="font-mono text-xs">{i.receiver_rfc}</span></p>
            </td>
            <td className="px-3 py-2 font-mono text-xs">{i.payments}</td>
            <td className="px-3 py-2 tabular-nums">{money(i.total)}</td>
            <td className="px-3 py-2">
              <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
              {i.replaced_by_id && <p className="text-xs text-slate-500">Sustituida</p>}
              {i.cancel_reason && i.status !== 'VIGENTE' && <p className="text-xs">{i.cancel_reason}</p>}
              {i.cancel_error && <p className="text-xs text-red-700">No se pudo cancelar: {i.cancel_error}</p>}
            </td>
            <td className="whitespace-nowrap px-3 py-2 text-right">
              <Button size="sm" variant="ghost" onClick={() => open(i.id, 'pdf')}><FileText className="size-4" />PDF</Button>
              <Button size="sm" variant="ghost" onClick={() => open(i.id, 'xml')}><FileCode2 className="size-4" />XML</Button>
              {!showPatient && i.kind === 'PACIENTE' && i.status === 'VIGENTE' &&
                <Button size="sm" variant="ghost" onClick={() => onAction('email', i)} aria-label="Enviar por correo"><Mail className="size-4" /></Button>}
              {!showPatient && manage && i.status === 'VIGENTE' && i.kind === 'PACIENTE' && !i.replaced_by_id &&
                <Button size="sm" variant="ghost" onClick={() => onAction('replace', i)}><Replace className="size-4" />Corregir</Button>}
              {manage && i.status === 'VIGENTE' && !i.replaced_by_id &&
                <Button size="sm" variant="ghost" onClick={() => onAction('cancel', i)} aria-label="Cancelar factura"><Ban className="size-4" /></Button>}
              {manage && i.status === 'VIGENTE' && i.replaced_by_id &&
                <Button size="sm" variant="ghost" onClick={() => onAction('retry', i)}><RefreshCw className="size-4" />Reintentar cancelación</Button>}
              {manage && i.status === 'CANCELACION_PENDIENTE' &&
                <Button size="sm" variant="ghost" onClick={() => onAction('refresh', i)}><RefreshCw className="size-4" />Consultar</Button>}
            </td>
          </tr>
        );
      })}
    </Table>
  );
}

function useSubmit(onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(fn: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await fn(); onClose(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return { error, busy, submit };
}

function ProfileModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ rfc: '', legalName: '', taxRegime: '', zip: '', cfdiUse: 'D01', email: '' });
  const { error, busy, submit } = useSubmit(onClose);
  const rfc = f.rfc.trim().toUpperCase();
  const kind = rfc.length === 13 ? 'pf' : rfc.length === 12 ? 'pm' : null;
  const regimes = Object.entries(REGIMES).filter(([, r]) => !kind || r[kind]);
  return (
    <Modal open onClose={onClose} title="Datos fiscales" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} onClick={() => submit(async () => { await api(`/patients/${patientId}/tax-profiles`, { method: 'POST', body: f }); onDone(); })}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Cópialos de la Constancia de Situación Fiscal de quien pide la factura (el paciente, su madre o padre, o una empresa).
        El nombre va como en la constancia, sin «S.A. de C.V.».</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="RFC" hint="13 caracteres si es persona, 12 si es empresa."><Input value={f.rfc} maxLength={13} className="font-mono uppercase" autoFocus onChange={(e) => setF({ ...f, rfc: e.target.value })} /></Field>
        <Field label="Código postal del domicilio fiscal"><Input value={f.zip} maxLength={5} inputMode="numeric" onChange={(e) => setF({ ...f, zip: e.target.value })} /></Field>
      </div>
      <Field label="Nombre o razón social"><Input value={f.legalName} maxLength={254} className="uppercase" onChange={(e) => setF({ ...f, legalName: e.target.value })} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Régimen fiscal">
          <Select value={f.taxRegime} onChange={(e) => setF({ ...f, taxRegime: e.target.value, cfdiUse: e.target.value === '616' ? 'S01' : f.cfdiUse })}>
            <option value="">Elige…</option>
            {regimes.map(([k, r]) => <option key={k} value={k}>{k} · {r.label}</option>)}
          </Select>
        </Field>
        <Field label="Uso del CFDI" hint="Personas: D01 para deducir en su declaración anual. Empresas: G03.">
          <Select value={f.cfdiUse} onChange={(e) => setF({ ...f, cfdiUse: e.target.value })}>
            {Object.entries(CFDI_USES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Correo para enviar la factura (opcional)"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
    </Modal>
  );
}

function ProfileSelect({ profiles, value, onChange }: { profiles: Profile[]; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="A nombre de">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {profiles.map((p) => <option key={p.id} value={p.id}>{p.legal_name} · {p.rfc} · {p.cfdi_use}</option>)}
      </Select>
    </Field>
  );
}

function IssueModal({ payment, profiles, onClose, onDone }: { payment: PayRow; profiles: Profile[]; onClose: () => void; onDone: (t: string) => void }) {
  const [profile, setProfile] = useState(profiles[0]?.id ?? '');
  const [send, setSend] = useState(true);
  const { error, busy, submit } = useSubmit(onClose);
  const p = profiles.find((x) => x.id === profile);
  return (
    <Modal open onClose={onClose} title={`Facturar recibo ${payment.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!profile} onClick={() => submit(async () => {
          const r = await api<{ folio: string; emailed: boolean }>(`/payments/${payment.id}/invoice`, { method: 'POST', body: { taxProfileId: profile, sendEmail: send } });
          onDone(`Factura ${r.folio} timbrada${r.emailed ? ' y enviada por correo' : ''}.`);
        })}><Stamp className="size-4" />Timbrar {money(payment.amount)}</Button></>}>
      {error && <Alert>{error}</Alert>}
      <ProfileSelect profiles={profiles} value={profile} onChange={setProfile} />
      <p className="text-sm text-slate-600">Se factura como pagada en una exhibición ({PAYMENT_METHOD[payment.method]}), con el detalle de lo que cubrió el pago.
        Revisa bien los datos: corregir después exige cancelar ante el SAT.</p>
      {p?.email
        ? <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />Enviar PDF y XML a {p.email}</label>
        : <p className="text-xs text-slate-500">Estos datos no tienen correo: descarga el PDF y el XML para entregarlos.</p>}
    </Modal>
  );
}

function ReplaceModal({ invoice, profiles, onClose, onDone }: { invoice: Invoice; profiles: Profile[]; onClose: () => void; onDone: (t: string) => void }) {
  const [profile, setProfile] = useState(profiles[0]?.id ?? '');
  const { error, busy, submit } = useSubmit(onClose);
  return (
    <Modal open onClose={onClose} title={`Corregir factura ${invoice.series}-${invoice.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!profile} onClick={() => submit(async () => {
          const r = await api<{ folio: string; oldStatus: string }>(`/invoices/${invoice.id}/replace`, { method: 'POST', body: { taxProfileId: profile } });
          onDone(`Se timbró ${r.folio}. La anterior: ${r.oldStatus === 'CANCELADA' ? 'cancelada' : r.oldStatus === 'ERROR' ? 'no se pudo cancelar; reintenta' : 'cancelación pendiente de aceptar'}.`);
        })}>Timbrar la corrección</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Se timbra una factura nueva con los mismos conceptos e importes, relacionada como sustitución,
        y se cancela la anterior ante el SAT con el motivo 01. Si los datos están mal, primero agrega los correctos.</p>
      <ProfileSelect profiles={profiles} value={profile} onChange={setProfile} />
    </Modal>
  );
}

function CancelModal({ invoice, onClose, onDone }: { invoice: Invoice; onClose: () => void; onDone: (t: string) => void }) {
  const [motive, setMotive] = useState('02');
  const [reason, setReason] = useState('');
  const { error, busy, submit } = useSubmit(onClose);
  return (
    <Modal open onClose={onClose} title={`Cancelar factura ${invoice.series}-${invoice.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Volver</Button>
        <Button variant="danger" loading={busy} onClick={() => submit(async () => {
          const r = await api<{ status: string }>(`/invoices/${invoice.id}/cancel`, { method: 'POST', body: { motive, reason } });
          onDone(r.status === 'CANCELADA' ? 'Factura cancelada; sus pagos quedaron libres.' : 'Cancelación solicitada: el receptor debe aceptarla en el buzón del SAT.');
        })}>Cancelar ante el SAT</Button></>}>
      {error && <Alert>{error}</Alert>}
      {invoice.kind === 'PACIENTE' && <Alert tone="blue">Si solo hay que corregir datos del receptor, usa «Corregir»: sustituye la factura en un paso.</Alert>}
      <Field label="Motivo ante el SAT">
        <Select value={motive} onChange={(e) => setMotive(e.target.value)}>
          <option value="02">02 · Comprobante con errores sin relación</option>
          <option value="03">03 · No se llevó a cabo la operación</option>
        </Select>
      </Field>
      <Field label="Explicación interna"><Textarea rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

function EmailModal({ invoice, profiles, onClose, onDone }: { invoice: Invoice; profiles: Profile[]; onClose: () => void; onDone: (t: string) => void }) {
  const [to, setTo] = useState(profiles.find((p) => p.rfc === invoice.receiver_rfc && p.email)?.email ?? '');
  const { error, busy, submit } = useSubmit(onClose);
  return (
    <Modal open onClose={onClose} title={`Enviar factura ${invoice.series}-${invoice.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!to} onClick={() => submit(async () => {
          await api(`/invoices/${invoice.id}/email`, { method: 'POST', body: { to } }); onDone(`Factura enviada a ${to}.`);
        })}><Mail className="size-4" />Enviar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Correo"><Input type="email" value={to} autoFocus onChange={(e) => setTo(e.target.value)} /></Field>
    </Modal>
  );
}

/** Caja → Facturas: todas las facturas del periodo y, para Dirección, la factura global del mes. */
export function InvoicesPanel() {
  const can = useCan();
  const qc = useQueryClient();
  const [range, setRange] = useState({ from: '', to: '' });
  const list = useQuery<Invoice[]>({ queryKey: ['invoices', range], queryFn: () => api('/invoices', { query: { from: range.from || undefined, to: range.to || undefined } }) });
  const [modal, setModal] = useState<null | { cancel: Invoice }>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['invoices'] });
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'green', text: ok }); refresh(); } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  };
  const vigentes = (list.data ?? []).filter((i) => i.status !== 'CANCELADA');
  return (
    <div className="space-y-4">
      {can('invoices:global') && <GlobalInvoice onDone={refresh} />}
      <Card title="Facturas emitidas" actions={<div className="flex items-center gap-2">
        <Input type="date" aria-label="Desde" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className="w-40" />
        <Input type="date" aria-label="Hasta" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className="w-40" />
      </div>}>
        {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {list.isLoading ? <Spinner /> : <>
          <p className="mb-2 text-sm text-slate-600">{vigentes.length} vigentes · total {money(vigentes.reduce((s, i) => s + i.total, 0))} · IVA {money(vigentes.reduce((s, i) => s + i.iva, 0))}</p>
          <InvoiceTable invoices={list.data ?? []} showPatient onAction={(kind, inv) => {
            if (kind === 'cancel') return setModal({ cancel: inv });
            if (kind === 'refresh') return act(() => api(`/invoices/${inv.id}/refresh`, { method: 'POST' }), 'Estado actualizado');
            if (kind === 'retry') return act(() => api(`/invoices/${inv.id}/cancel`, { method: 'POST', body: { reason: inv.cancel_reason ?? 'Sustituida' } }), 'Cancelación enviada');
          }} />
        </>}
      </Card>
      {modal && <CancelModal invoice={modal.cancel} onClose={() => setModal(null)} onDone={(t) => { refresh(); setMsg({ tone: 'green', text: t }); }} />}
    </div>
  );
}

function GlobalInvoice({ onDone }: { onDone: () => void }) {
  const prev = new Date(); prev.setDate(1); prev.setMonth(prev.getMonth() - 1);
  const [period, setPeriod] = useState({ year: prev.getFullYear(), month: prev.getMonth() + 1 });
  const q = useQuery<{ closed: boolean; existing: { folio: string; status: string } | null; payments: { folio: string; amount: number }[]; subtotal: number; iva: number; total: number }>({
    queryKey: ['invoice-global', period], queryFn: () => api('/invoices/global', { query: period }) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const years = [prev.getFullYear() - 1, prev.getFullYear(), new Date().getFullYear()].filter((v, i, a) => a.indexOf(v) === i);
  async function issue() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ folio: string; payments: number }>('/invoices/global', { method: 'POST', body: period });
      setMsg({ tone: 'green', text: `Factura global ${r.folio} timbrada con ${r.payments} pagos.` }); q.refetch(); onDone();
    } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); } finally { setBusy(false); }
  }
  return (
    <Card title="Factura global del mes">
      <p className="mb-3 text-sm text-slate-600">Ampara a «público en general» los pagos del mes que nadie pidió facturar. Se emite al terminar el mes
        (confirma el plazo con el contador). Después, esos pagos ya no se facturan a nombre de alguien.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Mes"><Select value={period.month} onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })}>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
        <Field label="Año"><Select value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}</Select></Field>
        {q.data && <p className="pb-2 text-sm text-slate-700">{q.data.payments.length} pagos sin factura · {money(q.data.total)}{q.data.iva > 0 ? ` (IVA ${money(q.data.iva)})` : ''}</p>}
        <Button loading={busy} disabled={!q.data?.closed || !!q.data?.existing || !q.data?.payments.length} onClick={issue}><Stamp className="size-4" />Timbrar global</Button>
      </div>
      {q.data?.existing && <p className="mt-2 text-sm text-slate-600">Ese mes ya tiene la factura global {q.data.existing.folio}.</p>}
      {q.data && !q.data.closed && <p className="mt-2 text-sm text-slate-600">El mes aún no termina.</p>}
      {msg && <div className="mt-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
    </Card>
  );
}

/** Configuración → Facturación (Dirección). */
export function InvoicingSettings() {
  const q = useQuery<{ legalName: string | null; rfc: string | null; taxRegime: string | null; taxZip: string | null; invoiceSeries: string;
    globalSeries: string; defaultProductKey: string | null; defaultTax: string; mode: string; sandbox: boolean }>({
    queryKey: ['invoicing-settings'], queryFn: () => api('/invoicing/settings') });
  const services = useQuery<{ id: string; name: string; active: boolean; sat_product_key: string | null; tax: string | null }[]>({
    queryKey: ['service-types-all'], queryFn: () => api('/service-types') });
  const [f, setF] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return <Spinner />;
  const d = q.data;
  const v = f ?? { legalName: d.legalName ?? '', rfc: d.rfc ?? '', taxRegime: d.taxRegime ?? '', taxZip: d.taxZip ?? '', invoiceSeries: d.invoiceSeries,
    globalSeries: d.globalSeries, defaultProductKey: d.defaultProductKey ?? '', defaultTax: d.defaultTax };
  const set = (k: string, val: string) => setF({ ...v, [k]: val });
  async function save() {
    setBusy(true); setMsg(null);
    try { await api('/invoicing/settings', { method: 'PUT', body: v }); await q.refetch(); setF(null); setMsg({ tone: 'green', text: 'Datos fiscales guardados.' }); }
    catch (e) { setMsg({ tone: 'red', text: errorText(e) }); } finally { setBusy(false); }
  }
  async function saveService(id: string, body: Record<string, unknown>) {
    setMsg(null);
    try { await api(`/service-types/${id}`, { method: 'PATCH', body }); await services.refetch(); }
    catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  }
  return (
    <div className="space-y-4">
      <Alert tone={d.mode === 'simulado' ? 'amber' : 'blue'}>
        {d.mode === 'simulado' ? 'Modo de prueba: las facturas no se timbran ante el SAT. Para facturar de verdad hay que contratar el PAC y configurar el servidor.'
          : `PAC: ${d.mode}${d.sandbox ? ' (ambiente de pruebas)' : ''}. El certificado de sello digital (CSD) se carga en el portal del PAC.`}
      </Alert>
      <Card title="Emisor">
        {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Razón social" hint="Como en la constancia, sin «S.A. de C.V.» ni «S.C.»."><Input value={v.legalName} className="uppercase" onChange={(e) => set('legalName', e.target.value)} /></Field>
          <Field label="RFC"><Input value={v.rfc} maxLength={13} className="font-mono uppercase" onChange={(e) => set('rfc', e.target.value)} /></Field>
          <Field label="Régimen fiscal">
            <Select value={v.taxRegime} onChange={(e) => set('taxRegime', e.target.value)}>
              <option value="">Elige…</option>
              {Object.entries(REGIMES).filter(([, r]) => v.rfc.trim().length === 13 ? r.pf : r.pm).map(([k, r]) => <option key={k} value={k}>{k} · {r.label}</option>)}
            </Select>
          </Field>
          <Field label="C.P. del lugar de expedición"><Input value={v.taxZip} maxLength={5} inputMode="numeric" onChange={(e) => set('taxZip', e.target.value)} /></Field>
          <Field label="Serie de facturas"><Input value={v.invoiceSeries} maxLength={10} className="uppercase" onChange={(e) => set('invoiceSeries', e.target.value)} /></Field>
          <Field label="Serie de la factura global"><Input value={v.globalSeries} maxLength={10} className="uppercase" onChange={(e) => set('globalSeries', e.target.value)} /></Field>
          <Field label="Clave SAT por omisión" hint="c_ClaveProdServ de 8 dígitos para cargos sin servicio; confírmala con el contador.">
            <Input value={v.defaultProductKey} maxLength={8} inputMode="numeric" className="font-mono" onChange={(e) => set('defaultProductKey', e.target.value)} /></Field>
          <Field label="IVA por omisión" hint="Los precios se capturan con IVA incluido.">
            <Select value={v.defaultTax} onChange={(e) => set('defaultTax', e.target.value)}>
              <option value="IVA16">IVA 16 %</option><option value="EXENTO">Exento</option>
            </Select>
          </Field>
        </div>
        <div className="mt-3 flex justify-end"><Button loading={busy} onClick={save}>Guardar</Button></div>
      </Card>
      <Card title="Clave SAT e IVA por servicio">
        <p className="mb-3 text-sm text-slate-600">Vacío = se usa lo de la clínica. El tratamiento de IVA de cada servicio lo define el contador.</p>
        {!services.data?.length ? <Empty>Sin servicios.</Empty> : (
          <Table head={['Servicio', 'Clave SAT', 'IVA']}>
            {services.data.filter((s) => s.active).map((s) => (
              <tr key={s.id}>
                <td className="px-3 py-2">{s.name}</td>
                <td className="px-3 py-2">
                  <Input key={s.sat_product_key ?? ''} defaultValue={s.sat_product_key ?? ''} maxLength={8} inputMode="numeric" className="w-32 font-mono"
                    aria-label={`Clave SAT de ${s.name}`} placeholder={d.defaultProductKey ?? ''}
                    onBlur={(e) => { const val = e.target.value.trim(); if (val !== (s.sat_product_key ?? '')) saveService(s.id, { satProductKey: val || null }); }} />
                </td>
                <td className="px-3 py-2">
                  <Select value={s.tax ?? ''} aria-label={`IVA de ${s.name}`} className="w-44" onChange={(e) => saveService(s.id, { tax: e.target.value || null })}>
                    <option value="">Como la clínica</option><option value="IVA16">IVA 16 %</option><option value="EXENTO">Exento</option>
                  </Select>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
