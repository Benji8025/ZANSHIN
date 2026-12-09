'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LockOpen, Receipt, Scissors } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { fmtDateTime, fmtDay } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, PageHeader, Spinner, Table, Textarea, cx } from '@/components/ui';
import { PAYMENT_METHOD, money, openReceipt, type Unbilled } from '@/components/billing';
import { InvoicesPanel } from '@/components/invoicing';
import { useCan } from '@/lib/session';

interface CashSession {
  id: string; opened_at: string; closed_at: string | null; abrio: string; cerro?: string | null; opening_amount: number; expected_amount: number;
  counted_amount: number | null; difference: number | null; close_notes?: string | null;
  byMethod: { method: string; count: number; total: number }[];
  payments: { id: string; folio: string; amount: number; method: string; reference: string | null; received_at: string; voided_at: string | null;
    patient_id: string; paciente: string; recibio: string }[];
}
interface Pending { debtors: { patient_id: string; paciente: string; phone: string | null; balance: number; desde: string | null }[]; unbilled: Unbilled[] }
interface DepositPending { appointment_id: string; patient_id: string; paciente: string; phone: string | null; starts_at: string; status: string;
  servicio: string; profesional: string; required: number; paid: number; missing: number }
type History = (Omit<CashSession, 'byMethod' | 'payments'> & { difference: number })[];

const Diff = ({ v }: { v: number }) => v === 0 ? <Badge tone="green">Cuadra</Badge>
  : <Badge tone={v < 0 ? 'red' : 'amber'}>{v < 0 ? 'Faltan' : 'Sobran'} {money(Math.abs(v))}</Badge>;

/** Caja: apertura, cobros del turno, corte y pendientes de cobro; y las facturas (Recepción y Dirección). */
export default function CashPage() {
  const can = useCan();
  const [view, setView] = useState<'caja' | 'facturas'>('caja');
  const tabs: { id: 'caja' | 'facturas'; label: string }[] = [{ id: 'caja', label: 'Caja y cobros' }, ...(can('invoices:issue') ? [{ id: 'facturas' as const, label: 'Facturas' }] : [])];
  return (
    <>
      <PageHeader title="Caja" subtitle="Cobros del día, corte de caja, cuentas pendientes y facturas." />
      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {tabs.map((t) => (
          <button key={t.id} onClick={() => setView(t.id)}
            className={cx('-mb-px border-b-2 px-3 py-2 text-sm font-medium', view === t.id ? 'border-teal-700 text-teal-800' : 'border-transparent text-slate-500 hover:text-slate-800')}>
            {t.label}
          </button>
        ))}
      </div>
      {view === 'caja' ? <CashView /> : <InvoicesPanel />}
    </>
  );
}

function CashView() {
  const qc = useQueryClient();
  const cur = useQuery<{ open: CashSession | null }>({ queryKey: ['cash-current'], queryFn: () => api('/cash/current'), refetchInterval: 60_000 });
  const pending = useQuery<Pending>({ queryKey: ['billing-pending'], queryFn: () => api('/billing/pending') });
  const deposits = useQuery<DepositPending[]>({ queryKey: ['deposits-pending'], queryFn: () => api('/billing/deposits-pending', { query: { days: '7' } }) });
  const history = useQuery<History>({ queryKey: ['cash-history'], queryFn: () => api('/cash/sessions') });
  const [modal, setModal] = useState<null | 'close' | { detail: string }>(null);
  const [opening, setOpening] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => ['cash-current', 'cash-history', 'billing-pending'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  async function open() {
    setError(null);
    try { await api('/cash/open', { method: 'POST', body: { openingAmount: Number(opening || 0) } }); setOpening(''); refresh(); }
    catch (e) { setError(errorText(e)); }
  }

  const s = cur.data?.open;
  return (
    <>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {cur.isLoading ? <Spinner /> : !s ? (
            <Card title="Caja cerrada">
              <p className="mb-3 text-sm text-slate-600">Abre la caja con el fondo de cambio para recibir pagos en efectivo. Las transferencias y tarjetas se registran aunque esté cerrada.</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Fondo inicial"><Input type="number" min={0} step="0.01" value={opening} placeholder="0.00" onChange={(e) => setOpening(e.target.value)} className="w-40" /></Field>
                <Button onClick={open}><LockOpen className="size-4" />Abrir caja</Button>
              </div>
            </Card>
          ) : (
            <Card title={<span className="flex items-center gap-2">Caja abierta <Badge tone="green">Desde {fmtDateTime(s.opened_at)}</Badge></span>}
              actions={<Button onClick={() => setModal('close')}><Scissors className="size-4" />Hacer corte</Button>}>
              <SessionBody s={s} />
            </Card>
          )}

          <Card title="Historial de cortes (30 días)">
            {history.isLoading ? <Spinner /> : !history.data?.length ? <Empty>Aún no hay cortes.</Empty> : (
              <Table head={['Turno', 'Abrió / cerró', 'Esperado', 'Contado', 'Diferencia']}>
                {history.data.map((h) => (
                  <tr key={h.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setModal({ detail: h.id })}>
                    <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(h.opened_at)}<p className="text-xs text-slate-500">a {fmtDateTime(h.closed_at!)}</p></td>
                    <td className="px-3 py-2 text-xs">{h.abrio}<br />{h.cerro}</td>
                    <td className="px-3 py-2 tabular-nums">{money(h.expected_amount)}</td>
                    <td className="px-3 py-2 tabular-nums">{money(h.counted_amount ?? 0)}</td>
                    <td className="px-3 py-2"><Diff v={h.difference} />{h.close_notes && <p className="text-xs text-slate-500">{h.close_notes}</p>}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="Por cobrar">
            {pending.isLoading ? <Spinner /> : !pending.data?.debtors.length ? <p className="text-sm text-slate-500">Nadie tiene adeudo.</p> : (
              <ul className="divide-y divide-slate-100">
                {pending.data.debtors.map((d) => (
                  <li key={d.patient_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>
                      <Link href={`/pacientes/${d.patient_id}?seccion=cuenta`} className="font-medium text-teal-800 hover:underline">{d.paciente}</Link>
                      <p className="text-xs text-slate-500">{d.desde && `Desde ${fmtDay(d.desde)}`}{d.phone && ` · ${d.phone}`}</p>
                    </div>
                    <span className="font-medium tabular-nums text-amber-800">{money(d.balance)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Citas sin anticipo (7 días)">
            <p className="mb-2 text-xs text-slate-500">Al confirmar se pide al paciente el anticipo; de preferencia por transferencia o tarjeta. Regístralo desde la cita en la agenda.</p>
            {deposits.isLoading ? <Spinner /> : !deposits.data?.length ? <p className="text-sm text-slate-500">Todas las citas próximas tienen su anticipo.</p> : (
              <ul className="divide-y divide-slate-100">
                {deposits.data.map((d) => (
                  <li key={d.appointment_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>
                      <Link href={`/pacientes/${d.patient_id}?seccion=cuenta`} className="font-medium text-teal-800 hover:underline">{d.paciente}</Link>
                      <p className="text-xs text-slate-500">{fmtDateTime(d.starts_at)} · {d.profesional}{d.status === 'CONFIRMADA' ? ' · confirmada' : ''}{d.phone && ` · ${d.phone}`}</p>
                    </div>
                    <span className="text-right">
                      <span className="block font-medium tabular-nums text-amber-800">{money(d.missing)}</span>
                      {d.paid > 0 && <span className="text-xs text-slate-500">pagó {money(d.paid)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {!!pending.data?.unbilled.length && (
            <Card title="Asistencias sin cargo">
              <p className="mb-2 text-xs text-slate-500">Citas marcadas «Asistió» cuyo servicio no tiene precio. Ponle precio al servicio en Configuración o cobra cada una desde la cuenta del paciente.</p>
              <ul className="divide-y divide-slate-100">
                {pending.data.unbilled.map((u) => (
                  <li key={u.appointment_id} className="py-2 text-sm">
                    <Link href={`/pacientes/${u.patient_id}?seccion=cuenta`} className="font-medium text-teal-800 hover:underline">{u.paciente}</Link>
                    <p className="text-xs text-slate-500">{fmtDateTime(u.starts_at)} · {u.servicio} · {u.profesional}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      {modal === 'close' && s && <CloseModal s={s} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && <DetailModal id={modal.detail} onClose={() => setModal(null)} />}
    </>
  );
}

function SessionBody({ s }: { s: CashSession }) {
  const total = s.byMethod.reduce((a, m) => a + m.total, 0);
  return (
    <div className="space-y-4">
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-slate-500">Fondo inicial</dt><dd className="font-medium tabular-nums">{money(s.opening_amount)}</dd></div>
        <div><dt className="text-slate-500">Efectivo esperado en caja</dt><dd className="text-lg font-semibold tabular-nums">{money(s.expected_amount)}</dd></div>
        <div><dt className="text-slate-500">Cobrado en el turno</dt><dd className="font-medium tabular-nums">{money(total)}</dd></div>
      </dl>
      {s.byMethod.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-sm">
          {s.byMethod.map((m) => <li key={m.method} className="rounded-md bg-slate-50 px-3 py-1.5 ring-1 ring-slate-200">
            {PAYMENT_METHOD[m.method]}: <span className="font-medium tabular-nums">{money(m.total)}</span> <span className="text-xs text-slate-500">({m.count})</span></li>)}
        </ul>
      )}
      {!s.payments.length ? <Empty>Sin cobros en este turno.</Empty> : (
        <Table head={['Recibo', 'Hora', 'Paciente', 'Forma de pago', 'Importe', '']}>
          {s.payments.map((p) => (
            <tr key={p.id} className={cx(p.voided_at && 'text-slate-400 line-through')}>
              <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.folio}</td>
              <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.received_at)}</td>
              <td className="px-3 py-2"><Link href={`/pacientes/${p.patient_id}?seccion=cuenta`} className="hover:underline">{p.paciente}</Link></td>
              <td className="px-3 py-2">{PAYMENT_METHOD[p.method]}{p.reference && <span className="text-xs text-slate-500"> · {p.reference}</span>}</td>
              <td className="px-3 py-2 tabular-nums">{money(p.amount)}</td>
              <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" onClick={() => openReceipt(p.id)} aria-label={`Recibo ${p.folio}`}><Receipt className="size-4" /></Button></td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

function CloseModal({ s, onClose, onDone }: { s: CashSession; onClose: () => void; onDone: () => void }) {
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const diff = counted === '' ? null : Math.round((Number(counted) - s.expected_amount) * 100) / 100;
  async function save() {
    setBusy(true); setError(null);
    try { await api('/cash/close', { method: 'POST', body: { countedAmount: Number(counted), notes } }); onDone(); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Corte de caja"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={counted === '' || (diff !== 0 && notes.trim() === '')} onClick={save}>Cerrar caja</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Cuenta el efectivo que hay físicamente en la caja, incluido el fondo inicial.</p>
      <p className="text-sm">Efectivo esperado: <span className="font-semibold tabular-nums">{money(s.expected_amount)}</span></p>
      <Field label="Efectivo contado"><Input type="number" min={0} step="0.01" autoFocus value={counted} onChange={(e) => setCounted(e.target.value)} /></Field>
      {diff !== null && <p className="text-sm"><Diff v={diff} /></p>}
      <Field label="Notas" hint={diff ? 'Obligatorias si hay diferencia.' : undefined}><Textarea value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Modal>
  );
}

function DetailModal({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useQuery<CashSession>({ queryKey: ['cash-session', id], queryFn: () => api(`/cash/sessions/${id}`) });
  return (
    <Modal open wide onClose={onClose} title="Detalle del corte">
      {q.isLoading ? <Spinner /> : !q.data ? <Alert>{errorText(q.error)}</Alert> : <>
        <p className="text-sm text-slate-600">{fmtDateTime(q.data.opened_at)} a {fmtDateTime(q.data.closed_at!)} · abrió {q.data.abrio}, cerró {q.data.cerro}</p>
        <p className="text-sm">Contado {money(q.data.counted_amount ?? 0)} · <Diff v={q.data.difference ?? 0} /></p>
        <SessionBody s={q.data} />
      </>}
    </Modal>
  );
}
