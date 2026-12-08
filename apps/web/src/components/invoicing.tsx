'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Archive, Ban, Check, Copy as CopyIcon, ExternalLink, Eye, FileCode2, FileText, Landmark, Mail, Plus, RefreshCw, Replace, Stamp, Trash2, Upload } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan } from '@/lib/session';
import { fmtDateTime } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, ReviewMark, Select, Spinner, Table, Textarea, cx } from '@/components/ui';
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
const STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'red' | 'blue' | 'slate' }> = {
  POR_EMITIR: { label: 'Por emitir en el SAT', tone: 'amber' },
  VIGENTE: { label: 'Vigente', tone: 'green' },
  CANCELACION_PENDIENTE: { label: 'Cancelación en proceso', tone: 'amber' },
  CANCELADA: { label: 'Cancelada', tone: 'red' },
  DESCARTADA: { label: 'Descartada', tone: 'slate' },
};
const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
/** «Servicio de factura electrónica» del SAT (se entra con la e.firma o contraseña de la persona moral). */
export const SAT_PORTAL_URL = 'https://portal.facturaelectronica.sat.gob.mx/';

interface Profile { id: string; rfc: string; legal_name: string; tax_regime: string; zip: string; cfdi_use: string; email: string | null }
export interface Invoice {
  id: string; kind: 'PACIENTE' | 'GLOBAL'; series: string; folio: string; uuid: string | null; status: string; issued_at: string; total: number;
  iva: number; simulated: boolean; receiver_rfc: string; receiver_name: string; periodo: string | null; emailed_at: string | null;
  cancel_motive: string | null; cancel_reason: string | null; cancel_error: string | null; replaced_by_id: string | null; replaces_id: string | null;
  payments: string | null; paciente: string | null; emitio: string; via: 'PAC' | 'PORTAL_SAT'; needs_adjust: boolean; pending_cancel: boolean;
  replaced_by_folio: string | null; replaced_by_status: string | null;
}
interface PayRow { id: string; folio: string; amount: number; method: string; received_at: string; invoiceable: boolean; blocker: string | null; inGlobal: string | null }
interface PatientInvoicing { profiles: Profile[]; invoices: Invoice[]; payments: PayRow[] }
type Settings = { ready: boolean; mode: string };
const useSettings = () => useQuery<Settings>({ queryKey: ['invoicing-settings'], queryFn: () => api('/invoicing/settings') });

const open = (id: string, kind: 'pdf' | 'xml') => window.open(`/api/invoices/${id}/${kind}`, '_blank', 'noopener');

type Msg = { tone: 'red' | 'green' | 'amber'; text: string } | null;
type ModalState = null | 'profile' | { issue: PayRow } | { replace: Invoice } | { cancel: Invoice } | { email: Invoice } | { portal: string };

/** Abre el modal que corresponde a cada acción de la tabla de facturas; lo comparten la ficha del paciente y Caja. */
function useInvoiceActions(refresh: () => void, setMsg: (m: Msg) => void, setModal: (m: ModalState) => void) {
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'green', text: ok }); refresh(); } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  };
  return (kind: Action, inv: Invoice) => {
    if (kind === 'refresh') return act(() => api(`/invoices/${inv.id}/refresh`, { method: 'POST' }),
      inv.via === 'PORTAL_SAT' ? 'Cancelación confirmada; sus pagos quedaron libres.' : 'Estado actualizado');
    if (kind === 'retry') return act(() => api(`/invoices/${inv.id}/cancel`, { method: 'POST', body: { reason: inv.cancel_reason ?? 'Sustituida por corrección' } }), 'Cancelación enviada');
    if (kind === 'portal') return setModal({ portal: inv.id });
    setModal({ [kind]: inv } as ModalState);
  };
}

/** Facturación del paciente, debajo de su cuenta (Recepción y Dirección). */
export function InvoicingSection({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const q = useQuery<PatientInvoicing>({ queryKey: ['invoicing', patientId], queryFn: () => api(`/patients/${patientId}/invoicing`) });
  const settings = useSettings();
  const [modal, setModal] = useState<ModalState>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['invoicing', patientId] }); qc.invalidateQueries({ queryKey: ['account', patientId] });
    qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['invoices-pending'] }); };
  const onAction = useInvoiceActions(refresh, setMsg, setModal);
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <Alert>{errorText(q.error)}</Alert>;
  const d = q.data;
  const portal = settings.data?.mode === 'portal';
  const pending = d.payments.filter((p) => !p.blocker?.startsWith('Ya está'));
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ tone: 'green', text: ok }); refresh(); } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  };
  const done = (t: string, tone: 'green' | 'amber' = 'green') => { refresh(); setMsg({ tone, text: t }); };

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
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.folio}
                  {p.inGlobal && <p className="font-sans text-xs text-slate-500">En la global {p.inGlobal}</p>}</td>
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
        <InvoiceTable invoices={d.invoices} onAction={onAction} />
      </Card>

      {modal === 'profile' && <ProfileModal patientId={patientId} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'issue' in modal &&
        <IssueModal payment={modal.issue} profiles={d.profiles} portal={portal} onClose={() => setModal(null)}
          onDone={(t, id) => { done(t); if (id) setModal({ portal: id }); }} />}
      {modal && typeof modal === 'object' && 'replace' in modal &&
        <ReplaceModal invoice={modal.replace} profiles={d.profiles} portal={portal} onClose={() => setModal(null)}
          onDone={(t, id) => { done(t); if (id) setModal({ portal: id }); }} />}
      {modal && typeof modal === 'object' && 'cancel' in modal &&
        <CancelModal invoice={modal.cancel} onClose={() => setModal(null)} onDone={(t) => done(t)} />}
      {modal && typeof modal === 'object' && 'email' in modal &&
        <EmailModal invoice={modal.email} profiles={d.profiles} onClose={() => setModal(null)} onDone={(t) => done(t)} />}
      {modal && typeof modal === 'object' && 'portal' in modal &&
        <PortalModal invoiceId={modal.portal} onClose={() => setModal(null)} onDone={(t, tone) => done(t, tone)} />}
    </div>
  );
}

type Action = 'replace' | 'cancel' | 'email' | 'refresh' | 'retry' | 'portal';

export function InvoiceTable({ invoices, onAction, showPatient }: { invoices: Invoice[]; onAction: (a: Action, inv: Invoice) => void; showPatient?: boolean }) {
  if (!invoices.length) return <Empty>Sin facturas.</Empty>;
  return (
    <Table head={['Folio', 'Fecha', showPatient ? 'Paciente / receptor' : 'Receptor', 'Recibos', 'Total', 'Estado', '']}>
      {invoices.map((i) => {
        const portal = i.via === 'PORTAL_SAT';
        const issued = i.status !== 'POR_EMITIR' && i.status !== 'DESCARTADA';
        return (
          <tr key={i.id} className={cx((i.status === 'CANCELADA' || i.status === 'DESCARTADA') && 'text-slate-400')}>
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
            <td className="px-3 py-2 font-mono text-xs">{i.kind === 'GLOBAL' && i.payments
              ? <span className="font-sans" title={i.payments}>{i.payments.split(', ').length} recibos</span> : i.payments}</td>
            <td className="px-3 py-2 tabular-nums">{money(i.total)}</td>
            <td className="px-3 py-2">
              <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
              {i.needs_adjust && <p className="mt-1"><Badge tone="amber"><AlertTriangle className="size-3" />Sustituir: lleva pagos ya facturados</Badge></p>}
              {i.pending_cancel && <p className="mt-1"><Badge tone="amber"><AlertTriangle className="size-3" />Cancélala en el SAT (motivo 01)</Badge></p>}
              {i.replaced_by_folio && <p className="text-xs text-slate-500">Sustituida por {i.replaced_by_folio}{i.replaced_by_status === 'POR_EMITIR' ? ' (por emitir)' : ''}</p>}
              {i.cancel_reason && i.status !== 'VIGENTE' && <p className="text-xs">{i.cancel_reason}</p>}
              {i.cancel_error && <p className="text-xs text-red-700">No se pudo cancelar: {i.cancel_error}</p>}
            </td>
            <td className="whitespace-nowrap px-3 py-2 text-right">
              {i.status === 'POR_EMITIR' && <Button size="sm" onClick={() => onAction('portal', i)}><Landmark className="size-4" />Emitir en el SAT</Button>}
              {issued && <>
                {portal && <Button size="sm" variant="ghost" onClick={() => onAction('portal', i)} aria-label="Ver datos"><Eye className="size-4" /></Button>}
                <Button size="sm" variant="ghost" onClick={() => open(i.id, 'pdf')}><FileText className="size-4" />PDF</Button>
                <Button size="sm" variant="ghost" onClick={() => open(i.id, 'xml')}><FileCode2 className="size-4" />XML</Button>
              </>}
              {!showPatient && i.kind === 'PACIENTE' && i.status === 'VIGENTE' &&
                <Button size="sm" variant="ghost" onClick={() => onAction('email', i)} aria-label="Enviar por correo"><Mail className="size-4" /></Button>}
              {i.status === 'VIGENTE' && !i.replaced_by_id && (i.kind === 'GLOBAL' ? i.needs_adjust : !showPatient) &&
                <Button size="sm" variant="ghost" onClick={() => onAction('replace', i)}><Replace className="size-4" />{i.kind === 'GLOBAL' ? 'Sustituir global' : 'Corregir'}</Button>}
              {i.status === 'VIGENTE' && !i.replaced_by_id &&
                <Button size="sm" variant="ghost" onClick={() => onAction('cancel', i)} aria-label="Cancelar factura"><Ban className="size-4" /></Button>}
              {i.pending_cancel && (portal
                ? <Button size="sm" variant="ghost" onClick={() => onAction('cancel', i)}><Ban className="size-4" />Registrar cancelación</Button>
                : <Button size="sm" variant="ghost" onClick={() => onAction('retry', i)}><RefreshCw className="size-4" />Reintentar cancelación</Button>)}
              {i.status === 'CANCELACION_PENDIENTE' &&
                <Button size="sm" variant="ghost" onClick={() => onAction('refresh', i)}><RefreshCw className="size-4" />{portal ? 'Ya se canceló' : 'Consultar'}</Button>}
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
  /** Si `fn` devuelve una función, corre después de cerrar el modal (p. ej., para abrir otro). */
  async function submit(fn: () => Promise<void | (() => void)>) {
    setBusy(true); setError(null);
    try { const next = await fn(); onClose(); if (typeof next === 'function') next(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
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

function IssueModal({ payment, profiles, portal, onClose, onDone }:
  { payment: PayRow; profiles: Profile[]; portal: boolean; onClose: () => void; onDone: (t: string, portalId?: string) => void }) {
  const [profile, setProfile] = useState(profiles[0]?.id ?? '');
  const [send, setSend] = useState(true);
  const { error, busy, submit } = useSubmit(onClose);
  const p = profiles.find((x) => x.id === profile);
  return (
    <Modal open onClose={onClose} title={`Facturar recibo ${payment.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!profile} onClick={() => submit(async () => {
          const r = await api<{ id: string; folio: string; emailed: boolean; status: string; globalToAdjust: string | null }>(`/payments/${payment.id}/invoice`,
            { method: 'POST', body: { taxProfileId: profile, sendEmail: send } });
          const adjust = r.globalToAdjust ? ` Después sustituye la global ${r.globalToAdjust} (Caja → Facturas).` : '';
          if (r.status === 'POR_EMITIR') return () => onDone(`Solicitud ${r.folio} lista: emítela en el portal del SAT y registra el XML.${adjust}`, r.id);
          onDone(`Factura ${r.folio} timbrada${r.emailed ? ' y enviada por correo' : ''}.${adjust}`);
        })}><Stamp className="size-4" />{portal ? 'Preparar solicitud' : 'Timbrar'} {money(payment.amount)}</Button></>}>
      {error && <Alert>{error}</Alert>}
      <ProfileSelect profiles={profiles} value={profile} onChange={setProfile} />
      {payment.inGlobal && <Alert tone="amber">Este pago ya va en la factura global {payment.inGlobal}. Se puede facturar a nombre del paciente,
        pero después hay que sustituir la global sin este pago (el sistema la marca para que no se olvide).</Alert>}
      <p className="text-sm text-slate-600">Se factura como pagada en una exhibición ({PAYMENT_METHOD[payment.method]}), con el detalle de lo que cubrió el pago.
        {portal ? ' El sistema prepara todos los datos; tú la emites en el portal del SAT y subes aquí el XML.' : ' Revisa bien los datos: corregir después exige cancelar ante el SAT.'}</p>
      {portal ? null : p?.email
        ? <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />Enviar PDF y XML a {p.email}</label>
        : <p className="text-xs text-slate-500">Estos datos no tienen correo: descarga el PDF y el XML para entregarlos.</p>}
    </Modal>
  );
}

function ReplaceModal({ invoice, profiles, portal, onClose, onDone }:
  { invoice: Invoice; profiles: Profile[]; portal: boolean; onClose: () => void; onDone: (t: string, portalId?: string) => void }) {
  const [profile, setProfile] = useState(profiles[0]?.id ?? '');
  const { error, busy, submit } = useSubmit(onClose);
  const global = invoice.kind === 'GLOBAL';
  return (
    <Modal open onClose={onClose} title={`${global ? 'Sustituir' : 'Corregir'} factura ${invoice.series}-${invoice.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!global && !profile} onClick={() => submit(async () => {
          const r = await api<{ id: string; folio: string; oldStatus: string; status: string }>(`/invoices/${invoice.id}/replace`,
            { method: 'POST', body: global ? {} : { taxProfileId: profile } });
          if (r.status === 'POR_EMITIR') return () => onDone(`Sustituta ${r.folio} preparada: emítela en el SAT relacionada con la anterior; luego cancela la anterior con motivo 01.`, r.id);
          onDone(`Se timbró ${r.folio}. La anterior: ${r.oldStatus === 'CANCELADA' ? 'cancelada' : r.oldStatus === 'ERROR' ? 'no se pudo cancelar; reintenta' : 'cancelación pendiente de aceptar'}.`);
        })}>{portal ? 'Preparar sustituta' : 'Timbrar la sustituta'}</Button></>}>
      {error && <Alert>{error}</Alert>}
      {global
        ? <p className="text-sm text-slate-600">Se prepara una global nueva del mismo mes sin los pagos que después se facturaron a nombre de alguien,
            relacionada como sustitución (04). Ya emitida, la anterior se cancela con el motivo 01.</p>
        : <><p className="text-sm text-slate-600">Se prepara una factura nueva con los mismos conceptos e importes, relacionada como sustitución (04);
            ya emitida, la anterior se cancela ante el SAT con el motivo 01. Si los datos están mal, primero agrega los correctos.</p>
          <ProfileSelect profiles={profiles} value={profile} onChange={setProfile} /></>}
    </Modal>
  );
}

function CancelModal({ invoice, onClose, onDone }: { invoice: Invoice; onClose: () => void; onDone: (t: string) => void }) {
  const portal = invoice.via === 'PORTAL_SAT';
  const replaced = !!invoice.replaced_by_id;
  const [motive, setMotive] = useState('02');
  const [reason, setReason] = useState(replaced ? `Sustituida por ${invoice.replaced_by_folio}` : '');
  const [pending, setPending] = useState(false);
  const { error, busy, submit } = useSubmit(onClose);
  return (
    <Modal open onClose={onClose} title={`${portal ? 'Registrar cancelación de' : 'Cancelar'} la factura ${invoice.series}-${invoice.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Volver</Button>
        <Button variant="danger" loading={busy} onClick={() => submit(async () => {
          const r = await api<{ status: string }>(`/invoices/${invoice.id}/cancel`, { method: 'POST', body: { motive: replaced ? undefined : motive, reason, pending } });
          onDone(r.status === 'CANCELADA' ? 'Factura cancelada; sus pagos quedaron libres.'
            : 'Cancelación en proceso: el receptor debe aceptarla en su buzón tributario. Cuando el SAT la marque cancelada, confírmalo aquí.');
        })}>{portal ? 'Registrar' : 'Cancelar ante el SAT'}</Button></>}>
      {error && <Alert>{error}</Alert>}
      {portal && <Alert tone="blue">Primero cancélala en el portal del SAT («Cancelar facturas»), con el mismo motivo. Aquí solo se registra lo que hiciste allá.
        {' '}<a className="underline" href={SAT_PORTAL_URL} target="_blank" rel="noreferrer">Abrir portal</a></Alert>}
      {!portal && invoice.kind === 'PACIENTE' && !replaced && <Alert tone="blue">Si solo hay que corregir datos del receptor, usa «Corregir»: sustituye la factura en un paso.</Alert>}
      {replaced
        ? <p className="text-sm text-slate-700">Motivo <b>01 · Comprobante emitido con errores con relación</b>, con el folio fiscal de la sustituta {invoice.replaced_by_folio}.</p>
        : <Field label="Motivo ante el SAT">
            <Select value={motive} onChange={(e) => setMotive(e.target.value)}>
              <option value="02">02 · Comprobante con errores sin relación</option>
              <option value="03">03 · No se llevó a cabo la operación</option>
            </Select>
          </Field>}
      <Field label="Explicación interna"><Textarea rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
      {portal && <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={pending} onChange={(e) => setPending(e.target.checked)} />
        El SAT la dejó «en proceso» (el receptor debe aceptar la cancelación)</label>}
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

// --- Portal del SAT ------------------------------------------------------
interface Detail extends Invoice {
  emitter: { rfc: string; name: string; regime: string; zip: string };
  receiver: { rfc: string; name: string; regime: string; zip: string; use: string; email?: string | null };
  payment_form: string; paymentFormLabel: string; subtotal: number; hasSatPdf: boolean; registered_at: string | null;
  items: { position: number; ident: string | null; product_key: string; unit_key: string; unitName: string; description: string; quantity: number;
    unit_price: number; subtotal: number; tax: 'IVA16' | 'EXENTO'; iva: number; total: number; objetoImp: string; payment_folio: string }[];
  portal: { tipo: string; metodoPago: string; moneda: string; exportacion: string; usoCfdi: string; regimenReceptor: string;
    global: { periodicidad: string; meses: string; anio: number } | null; relacion: { tipo: string; uuid: string } | null };
}

function Copy({ label, value, mono }: { label: string; value: string | number; mono?: boolean }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2 border-b border-slate-100 py-1.5 text-sm last:border-0">
      <span className="text-slate-500">{label}</span>
      <span className="flex items-center gap-1.5">
        <span className={cx('text-right text-slate-900', mono && 'font-mono text-xs')}>{value}</span>
        <button type="button" aria-label={`Copiar ${label}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          onClick={async () => { await navigator.clipboard?.writeText(String(value)); setOk(true); setTimeout(() => setOk(false), 1200); }}>
          {ok ? <Check className="size-3.5 text-green-600" /> : <CopyIcon className="size-3.5" />}
        </button>
      </span>
    </div>
  );
}

const readText = (f: File) => f.text();
const readBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

/** Lo que Recepción captura en el portal del SAT, y la subida del XML que entrega el SAT. */
function PortalModal({ invoiceId, onClose, onDone }: { invoiceId: string; onClose: () => void; onDone: (t: string, tone?: 'green' | 'amber') => void }) {
  const q = useQuery<Detail>({ queryKey: ['invoice', invoiceId], queryFn: () => api(`/invoices/${invoiceId}`) });
  const [xml, setXml] = useState<File | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const [send, setSend] = useState(true);
  const [discard, setDiscard] = useState<string | null>(null);
  const { error, busy, submit } = useSubmit(onClose);
  const d = q.data;
  const pending = d?.status === 'POR_EMITIR';
  const money2 = (v: number) => v.toFixed(2);
  return (
    <Modal open onClose={onClose} wide title={d ? `${pending ? 'Emitir en el SAT' : 'Factura'} ${d.series}-${d.folio}` : 'Factura'}
      footer={!d ? undefined : pending ? (discard !== null
        ? <><Button variant="secondary" onClick={() => setDiscard(null)}>Volver</Button>
            <Button variant="danger" loading={busy} onClick={() => submit(async () => {
              await api(`/invoices/${invoiceId}/discard`, { method: 'POST', body: { reason: discard } }); onDone('Solicitud descartada; sus pagos quedaron libres.');
            })}>Descartar solicitud</Button></>
        : <><Button variant="ghost" onClick={() => setDiscard('')}><Trash2 className="size-4" />Descartar</Button>
            <Button variant="secondary" onClick={onClose}>Cerrar</Button>
            <Button loading={busy} disabled={!xml} onClick={() => submit(async () => {
              const body = { xml: await readText(xml!), pdfBase64: pdf ? await readBase64(pdf) : undefined, sendEmail: send };
              const r = await api<{ emailed: boolean; cancelOld: string | null }>(`/invoices/${invoiceId}/register`, { method: 'POST', body });
              onDone(`Factura ${d.series}-${d.folio} registrada${r.emailed ? ' y enviada por correo' : ''}.` +
                (r.cancelOld ? ' Ahora cancela en el SAT la factura anterior con motivo 01 y regístralo aquí.' : ''), r.cancelOld ? 'amber' : 'green');
            })}><Upload className="size-4" />Registrar factura</Button></>)
        : <Button variant="secondary" onClick={onClose}>Cerrar</Button>}>
      {error && <Alert>{error}</Alert>}
      {!d ? <Spinner /> : <>
        {pending && discard === null && (
          <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
            <li>Entra al <a className="font-medium text-teal-800 underline" href={SAT_PORTAL_URL} target="_blank" rel="noreferrer">
              portal de factura electrónica del SAT <ExternalLink className="inline size-3.5" /></a> con la e.firma o contraseña de la clínica.</li>
            <li>Genera la factura con los datos de abajo (cada dato tiene botón para copiarlo).</li>
            <li>Descarga el XML (y el PDF si quieres) y súbelos aquí. El sistema revisa que coincidan con esta solicitud.</li>
          </ol>
        )}
        {discard !== null && <Field label="¿Por qué no se emitirá?"><Textarea rows={2} value={discard} maxLength={500} autoFocus onChange={(e) => setDiscard(e.target.value)} /></Field>}
        {discard === null && <>
          <div className="grid gap-4 md:grid-cols-2">
            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Comprobante</h3>
              <Copy label="Serie" value={d.series} mono />
              <Copy label="Folio" value={d.folio} mono />
              <Copy label="Tipo" value={d.portal.tipo} />
              <Copy label="Forma de pago" value={d.paymentFormLabel} />
              <Copy label="Método de pago" value={d.portal.metodoPago} />
              <Copy label="Moneda" value={d.portal.moneda} />
              <Copy label="Exportación" value={d.portal.exportacion} />
              {d.portal.global && <>
                <Copy label="Periodicidad" value={d.portal.global.periodicidad} />
                <Copy label="Mes" value={d.portal.global.meses} mono />
                <Copy label="Año" value={d.portal.global.anio} mono />
              </>}
              {d.portal.relacion && <>
                <Copy label="Tipo de relación" value={d.portal.relacion.tipo} />
                <Copy label="Folio fiscal relacionado" value={d.portal.relacion.uuid} mono />
              </>}
            </section>
            <section>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Receptor</h3>
              <Copy label="RFC" value={d.receiver.rfc} mono />
              <Copy label="Nombre" value={d.receiver.name} />
              <Copy label="Código postal" value={d.receiver.zip} mono />
              <Copy label="Régimen fiscal" value={d.portal.regimenReceptor} />
              <Copy label="Uso del CFDI" value={d.portal.usoCfdi} />
              {d.uuid && <Copy label="Folio fiscal (UUID)" value={d.uuid.toUpperCase()} mono />}
            </section>
          </div>
          <section>
            <h3 className="mb-1 mt-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Conceptos</h3>
            <div className="space-y-2">
              {d.items.map((i) => (
                <div key={i.position} className="rounded-md border border-slate-200 px-3 py-1">
                  <Copy label="Clave de producto o servicio" value={i.product_key} mono />
                  {i.ident && <Copy label="No. de identificación" value={i.ident} mono />}
                  <Copy label="Clave de unidad" value={`${i.unit_key} - ${i.unitName}`} />
                  <Copy label="Descripción" value={i.description} />
                  <Copy label="Cantidad" value={i.quantity} mono />
                  <Copy label="Valor unitario (sin IVA)" value={money2(i.unit_price)} mono />
                  <Copy label="Objeto de impuesto" value="02 - Sí objeto de impuesto" />
                  <Copy label="Impuesto" value={i.tax === 'IVA16' ? `IVA trasladado 16 % (tasa 0.160000): ${money2(i.iva)}` : 'IVA trasladado, tipo de factor Exento'} />
                </div>
              ))}
            </div>
            <p className="mt-2 text-right text-sm text-slate-700">Subtotal {money(d.subtotal)} · IVA {money(d.iva)} · <b>Total {money(d.total)}</b></p>
          </section>
          {pending && (
            <section className="mt-2 grid gap-3 rounded-md bg-slate-50 p-3 sm:grid-cols-2">
              <Field label="XML que entregó el SAT"><Input type="file" accept=".xml,text/xml,application/xml" onChange={(e) => setXml(e.target.files?.[0] ?? null)} /></Field>
              <Field label="PDF del SAT (opcional)" hint="Si no lo subes, el sistema genera la representación impresa.">
                <Input type="file" accept="application/pdf" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} /></Field>
              {d.kind === 'PACIENTE' && d.receiver.email &&
                <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />
                  Enviar PDF y XML a {d.receiver.email} al registrar</label>}
            </section>
          )}
        </>}
      </>}
    </Modal>
  );
}

/** Caja → Facturas: pendientes, la factura global del mes y todas las facturas del periodo. */
export function InvoicesPanel() {
  const can = useCan();
  const qc = useQueryClient();
  const [range, setRange] = useState({ from: '', to: '' });
  const list = useQuery<Invoice[]>({ queryKey: ['invoices', range], queryFn: () => api('/invoices', { query: { from: range.from || undefined, to: range.to || undefined } }) });
  const [modal, setModal] = useState<ModalState>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const settings = useSettings();
  const refresh = () => { qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['invoices-pending'] });
    qc.invalidateQueries({ queryKey: ['invoice-global'] }); };
  const onAction = useInvoiceActions(refresh, setMsg, setModal);
  const done = (t: string, tone: 'green' | 'amber' = 'green') => { refresh(); setMsg({ tone, text: t }); };
  const vigentes = (list.data ?? []).filter((i) => i.status === 'VIGENTE' || i.status === 'CANCELACION_PENDIENTE');
  return (
    <div className="space-y-4">
      <PendingWork />
      {can('invoices:global') && <GlobalInvoice portal={settings.data?.mode === 'portal'} onDone={(t, id) => { done(t); if (id) setModal({ portal: id }); }} />}
      <Card title="Facturas" actions={<div className="flex items-center gap-2">
        <Input type="date" aria-label="Desde" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className="w-40" />
        <Input type="date" aria-label="Hasta" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className="w-40" />
      </div>}>
        {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
        {list.isLoading ? <Spinner /> : <>
          <p className="mb-2 text-sm text-slate-600">{vigentes.length} vigentes · total {money(vigentes.reduce((s, i) => s + i.total, 0))} · IVA {money(vigentes.reduce((s, i) => s + i.iva, 0))}</p>
          <InvoiceTable invoices={list.data ?? []} showPatient onAction={onAction} />
        </>}
      </Card>
      {modal && typeof modal === 'object' && 'cancel' in modal &&
        <CancelModal invoice={modal.cancel} onClose={() => setModal(null)} onDone={(t) => done(t)} />}
      {modal && typeof modal === 'object' && 'replace' in modal &&
        <ReplaceModal invoice={modal.replace} profiles={[]} portal={settings.data?.mode === 'portal'} onClose={() => setModal(null)}
          onDone={(t, id) => { done(t); if (id) setModal({ portal: id }); }} />}
      {modal && typeof modal === 'object' && 'portal' in modal &&
        <PortalModal invoiceId={modal.portal} onClose={() => setModal(null)} onDone={(t, tone) => done(t, tone)} />}
    </div>
  );
}

const fmtDeadline = (iso: string) => new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

/** Avisos: global del mes anterior por emitir (plazo del SAT), solicitudes pendientes y facturas por ajustar. */
function PendingWork() {
  const q = useQuery<{ global: { year: number; month: number; deadline: string; status: string | null; folio: string | null; unbilledPayments: number };
    porEmitir: number; porAjustar: number; porCancelar: number }>({ queryKey: ['invoices-pending'], queryFn: () => api('/invoices/pending-work') });
  if (!q.data) return null;
  const { global: g, porEmitir, porAjustar, porCancelar } = q.data;
  const late = new Date(g.deadline).getTime() < Date.now();
  const items: string[] = [];
  if (g.status !== 'VIGENTE' && g.unbilledPayments > 0) {
    items.push(`Factura global de ${MONTHS[g.month - 1].toLowerCase()} ${g.year}: ${g.status === 'POR_EMITIR' ? `la solicitud ${g.folio} falta emitirla en el SAT` : `${g.unbilledPayments} pagos sin facturar`}. ` +
      (late ? `El plazo del SAT venció el ${fmtDeadline(g.deadline)}: emítela cuanto antes y coméntalo con el contador.` : `Plazo del SAT: ${fmtDeadline(g.deadline)}.`));
  }
  if (porEmitir) items.push(`${porEmitir} ${porEmitir === 1 ? 'solicitud' : 'solicitudes'} por emitir en el portal del SAT.`);
  if (porAjustar) items.push(`${porAjustar} ${porAjustar === 1 ? 'factura global lleva' : 'facturas globales llevan'} pagos que después se facturaron a nombre del paciente: sustitúyela.`);
  if (porCancelar) items.push(`${porCancelar} ${porCancelar === 1 ? 'factura sustituida falta' : 'facturas sustituidas faltan'} de cancelar en el SAT (motivo 01).`);
  if (!items.length) return null;
  return <Alert tone={late && g.status !== 'VIGENTE' && g.unbilledPayments > 0 ? 'red' : 'amber'}>
    <ul className="list-disc space-y-0.5 pl-4">{items.map((t) => <li key={t}>{t}</li>)}</ul></Alert>;
}

function GlobalInvoice({ portal, onDone }: { portal: boolean; onDone: (t: string, portalId?: string) => void }) {
  const prev = new Date(); prev.setDate(1); prev.setMonth(prev.getMonth() - 1);
  const [period, setPeriod] = useState({ year: prev.getFullYear(), month: prev.getMonth() + 1 });
  const q = useQuery<{ closed: boolean; deadline: string; existing: { id: string; folio: string; status: string } | null; payments: { folio: string; amount: number }[];
    subtotal: number; iva: number; total: number }>({
    queryKey: ['invoice-global', period], queryFn: () => api('/invoices/global', { query: period }) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const years = [prev.getFullYear() - 1, prev.getFullYear(), new Date().getFullYear()].filter((v, i, a) => a.indexOf(v) === i);
  async function issue() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ id: string; folio: string; payments: number; status: string }>('/invoices/global', { method: 'POST', body: period });
      q.refetch();
      if (r.status === 'POR_EMITIR') onDone(`Global ${r.folio} preparada con ${r.payments} pagos: emítela en el portal del SAT y registra el XML.`, r.id);
      else onDone(`Factura global ${r.folio} timbrada con ${r.payments} pagos.`);
    } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); } finally { setBusy(false); }
  }
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">Factura global del mes
      <ReviewMark note="Confirmar con el contador el plazo vigente para emitir la global y la periodicidad (mensual, bimestral, etc.)." /></span>}>
      <p className="mb-3 text-sm text-slate-600">Ampara a «público en general» los pagos del mes que nadie pidió facturar. Se emite al terminar el mes, dentro
        de las 24 horas siguientes (regla del SAT; confírmalo con el contador). Si después alguien pide factura de un pago que ya va en la global, se le factura
        y la global se sustituye sin ese pago.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Mes"><Select value={period.month} onChange={(e) => setPeriod({ ...period, month: Number(e.target.value) })}>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>
        <Field label="Año"><Select value={period.year} onChange={(e) => setPeriod({ ...period, year: Number(e.target.value) })}>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}</Select></Field>
        {q.data && <p className="pb-2 text-sm text-slate-700">{q.data.payments.length} pagos sin factura · {money(q.data.total)}{q.data.iva > 0 ? ` (IVA ${money(q.data.iva)})` : ''}</p>}
        <Button loading={busy} disabled={!q.data?.closed || !!q.data?.existing || !q.data?.payments.length} onClick={issue}>
          <Stamp className="size-4" />{portal ? 'Preparar global' : 'Timbrar global'}</Button>
      </div>
      {q.data?.existing && <p className="mt-2 text-sm text-slate-600">Ese mes ya tiene la factura global {q.data.existing.folio}
        {q.data.existing.status === 'POR_EMITIR' ? ' (por emitir en el SAT: búscala abajo).' : '.'}</p>}
      {q.data && !q.data.closed && <p className="mt-2 text-sm text-slate-600">El mes aún no termina. Plazo para emitirla: {fmtDeadline(q.data.deadline)}.</p>}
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
        {d.mode === 'portal' ? <>Las facturas se emiten en el <a className="underline" href={SAT_PORTAL_URL} target="_blank" rel="noreferrer">portal del SAT</a>:
          el sistema prepara cada solicitud con estos datos y Recepción registra el XML que entrega el SAT. La razón social es persona moral
          (régimen 601, General de Ley) y los servicios llevan IVA 16 % salvo los que el contador indique como exentos.</>
          : d.mode === 'simulado' ? 'Modo de prueba: las facturas no se timbran ante el SAT. Para facturar de verdad hay que contratar el PAC y configurar el servidor.'
          : `PAC: ${d.mode}${d.sandbox ? ' (ambiente de pruebas)' : ''}. El certificado de sello digital (CSD) se carga en el portal del PAC.`}
      </Alert>
      <Card title={<span className="flex flex-wrap items-center gap-2">Emisor
        <ReviewMark note="Confirmar régimen 601, clave SAT por omisión e IVA por omisión con el contador." /></span>}>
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
      <Card title={<span className="flex flex-wrap items-center gap-2">Clave SAT e IVA por servicio
        <ReviewMark note="Qué servicios van exentos de IVA (si aplica la exención de servicios médicos a psicología y psiquiatría prestados por una persona moral) y qué clave c_ClaveProdServ lleva cada uno." /></span>}>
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
