'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Banknote, Package, Percent, Plus, Receipt } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useServiceTypes } from '@/lib/queries';
import { DISCIPLINE, fmtDateTime, fmtDay } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Input, Modal, Select, Spinner, Table, Textarea, cx } from '@/components/ui';

/** En este orden aparecen al cobrar: la clínica prefiere transferencia o tarjeta sobre efectivo. */
export const PAYMENT_METHOD: Record<string, string> = {
  TRANSFERENCIA: 'Transferencia', TARJETA_DEBITO: 'Tarjeta de débito', TARJETA_CREDITO: 'Tarjeta de crédito', EFECTIVO: 'Efectivo', OTRO: 'Otro',
};
export const CHARGE_KIND: Record<string, string> = { SESION: 'Sesión', INASISTENCIA: 'Inasistencia', PAQUETE: 'Paquete', OTRO: 'Otro' };
export const money = (v: number) => v.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

interface Charge {
  id: string; kind: string; description: string; service_date: string; amount: number; discount: number; discount_reason: string | null;
  paid: number; pending: number; auto: boolean; appointment_id: string | null; covered_by_package_id: string | null;
  profesional: string | null; cancelled_at: string | null; cancel_reason: string | null;
}
interface Payment {
  id: string; folio: string; amount: number; applied: number; method: string; reference: string | null; payer_name: string | null;
  received_at: string; recibio: string; voided_at: string | null; void_reason: string | null;
}
interface Pack {
  id: string; name: string; discipline: string; servicio: string | null; sessions_total: number; used: number; remaining: number;
  price: number; expires_on: string | null; expired: boolean; cancelled_at: string | null; cancel_reason: string | null;
}
export interface Unbilled { appointment_id: string; patient_id: string; paciente: string; starts_at: string; servicio: string; profesional: string }
interface Account { patient: { nombre: string }; balance: number; charges: Charge[]; payments: Payment[]; packages: Pack[]; unbilled: Unbilled[] }

export const openReceipt = (id: string) => window.open(`/api/payments/${id}/receipt.pdf`, '_blank', 'noopener');

/** Saldo con su significado: adeudo, al corriente o saldo a favor. */
export function BalanceBadge({ balance }: { balance: number }) {
  if (balance > 0) return <Badge tone="amber">Adeuda {money(balance)}</Badge>;
  if (balance < 0) return <Badge tone="blue">Saldo a favor {money(-balance)}</Badge>;
  return <Badge tone="green">Al corriente</Badge>;
}

/** Pestaña «Cuenta» del paciente (Recepción y Dirección). */
export function AccountSection({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const q = useQuery<Account>({ queryKey: ['account', patientId], queryFn: () => api(`/patients/${patientId}/account`) });
  const [modal, setModal] = useState<null | 'pay' | 'package' | { charge: Unbilled | null } | { discount: Charge } | { cancel: Charge }
    | { void: Payment } | { cancelPkg: Pack }>(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['account', patientId] }); qc.invalidateQueries({ queryKey: ['billing-pending'] });
    qc.invalidateQueries({ queryKey: ['cash-current'] }); };

  if (q.isLoading) return <Spinner />;
  if (!q.data) return <Alert>{errorText(q.error)}</Alert>;
  const a = q.data;
  const charges = a.charges.filter((c) => showCancelled || !c.cancelled_at);
  const payments = a.payments.filter((p) => showCancelled || !p.voided_at);
  const hidden = a.charges.length - a.charges.filter((c) => !c.cancelled_at).length + a.payments.length - a.payments.filter((p) => !p.voided_at).length;

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-slate-500">Saldo</p>
            <p className={cx('text-2xl font-semibold tabular-nums', a.balance > 0 ? 'text-amber-800' : a.balance < 0 ? 'text-sky-800' : 'text-slate-900')}>
              {money(Math.abs(a.balance))}
            </p>
            <BalanceBadge balance={a.balance} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setModal({ charge: null })}><Plus className="size-4" />Cargo</Button>
            <Button variant="secondary" onClick={() => setModal('package')}><Package className="size-4" />Vender paquete</Button>
            <Button onClick={() => setModal('pay')}><Banknote className="size-4" />Registrar pago</Button>
          </div>
        </div>
      </Card>

      {a.unbilled.length > 0 && (
        <Alert tone="amber">
          <p className="font-medium">Asistencias sin cargo</p>
          <p className="mb-2">El servicio de estas citas no tiene precio configurado. Captura el cargo o deja constancia de que no se cobra.</p>
          <ul className="space-y-1">
            {a.unbilled.map((u) => (
              <li key={u.appointment_id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{fmtDateTime(u.starts_at)} · {u.servicio} · {u.profesional}</span>
                <Button size="sm" variant="secondary" onClick={() => setModal({ charge: u })}>Cobrar</Button>
              </li>
            ))}
          </ul>
        </Alert>
      )}

      <Card title="Cargos" actions={hidden > 0 && <label className="flex items-center gap-2 text-xs text-slate-600">
        <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />Mostrar cancelados y anulados ({hidden})</label>}>
        {!charges.length ? <Empty>Sin cargos.</Empty> : (
          <Table head={['Fecha', 'Concepto', 'Importe', 'Pagado', 'Pendiente', '']}>
            {charges.map((c) => (
              <tr key={c.id} className={cx(c.cancelled_at && 'text-slate-400 line-through decoration-slate-300')}>
                <td className="whitespace-nowrap px-3 py-2">{fmtDay(c.service_date)}</td>
                <td className="px-3 py-2">
                  <span className="font-medium text-slate-800">{c.description}</span>
                  <span className="ml-2 text-xs text-slate-500">{CHARGE_KIND[c.kind]}{c.profesional && ` · ${c.profesional}`}</span>
                  {c.discount > 0 && <p className="text-xs text-slate-500 no-underline">Descuento {money(c.discount)}: {c.discount_reason}</p>}
                  {c.cancelled_at && <p className="text-xs text-red-700">Cancelado: {c.cancel_reason}</p>}
                </td>
                <td className="px-3 py-2 tabular-nums">{money(c.amount - c.discount)}</td>
                <td className="px-3 py-2 tabular-nums">{money(c.paid)}</td>
                <td className="px-3 py-2 tabular-nums">{c.pending > 0 ? <span className="font-medium text-amber-800">{money(c.pending)}</span> : '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  {!c.cancelled_at && c.amount - c.discount > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => setModal({ discount: c })} aria-label="Descuento"><Percent className="size-4" /></Button>)}
                  {!c.cancelled_at && c.kind !== 'PAQUETE' && (
                    <Button size="sm" variant="ghost" onClick={() => setModal({ cancel: c })} aria-label="Cancelar cargo"><Ban className="size-4" /></Button>)}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title="Pagos">
        {!payments.length ? <Empty>Sin pagos.</Empty> : (
          <Table head={['Recibo', 'Fecha', 'Forma de pago', 'Importe', 'Aplicado', '']}>
            {payments.map((p) => (
              <tr key={p.id} className={cx(p.voided_at && 'text-slate-400')}>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.folio}{p.voided_at && <span className="ml-1"><Badge tone="red">Anulado</Badge></span>}</td>
                <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(p.received_at)}<p className="text-xs text-slate-500">{p.recibio}</p></td>
                <td className="px-3 py-2">{PAYMENT_METHOD[p.method]}{p.reference && <p className="text-xs text-slate-500">{p.reference}</p>}
                  {p.voided_at && <p className="text-xs text-red-700">{p.void_reason}</p>}</td>
                <td className="px-3 py-2 tabular-nums">{money(p.amount)}</td>
                <td className="px-3 py-2 tabular-nums">{p.voided_at ? '—' : money(p.applied)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">
                  <Button size="sm" variant="ghost" onClick={() => openReceipt(p.id)}><Receipt className="size-4" />Recibo</Button>
                  {!p.voided_at && <Button size="sm" variant="ghost" onClick={() => setModal({ void: p })} aria-label="Anular pago"><Ban className="size-4" /></Button>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      {a.packages.length > 0 && (
        <Card title="Paquetes">
          <ul className="divide-y divide-slate-100">
            {a.packages.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div>
                  <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">{k.name}
                    {k.cancelled_at ? <Badge tone="red">Cancelado</Badge> : k.expired ? <Badge tone="slate">Vencido</Badge>
                      : k.remaining === 0 ? <Badge tone="slate">Agotado</Badge> : <Badge tone="green">{k.remaining} de {k.sessions_total} disponibles</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">{k.servicio ?? `Cualquier servicio de ${DISCIPLINE[k.discipline].toLowerCase()}`} · {money(k.price)}
                    {k.expires_on && ` · vence ${fmtDay(k.expires_on)}`}{k.cancelled_at && ` · ${k.cancel_reason}`}</p>
                </div>
                {!k.cancelled_at && k.used === 0 && <Button size="sm" variant="ghost" onClick={() => setModal({ cancelPkg: k })}><Ban className="size-4" />Cancelar</Button>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {modal === 'pay' && <PaymentModal patientId={patientId} balance={a.balance} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'package' && <PackageModal patientId={patientId} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'charge' in modal &&
        <ChargeModal patientId={patientId} appointment={modal.charge} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'discount' in modal && <DiscountModal charge={modal.discount} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'cancel' in modal && <ReasonModal title={`Cancelar cargo: ${modal.cancel.description}`}
        hint={modal.cancel.paid > 0 ? `Tiene ${money(modal.cancel.paid)} pagados: ese dinero queda como saldo a favor del paciente.` : 'El cargo deja de contar en el saldo; queda en el historial.'}
        action="Cancelar cargo" url={`/charges/${modal.cancel.id}/cancel`} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'void' in modal && <ReasonModal title={`Anular pago ${modal.void.folio}`}
        hint="Úsalo si el pago no se recibió en realidad (transferencia rechazada, captura duplicada). Lo que cubría vuelve a quedar pendiente. El recibo se marcará como anulado."
        action="Anular pago" url={`/payments/${modal.void.id}/void`} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'cancelPkg' in modal && <ReasonModal title={`Cancelar ${modal.cancelPkg.name}`}
        hint="Se cancela el paquete y su cargo. Lo que se hubiera pagado queda como saldo a favor."
        action="Cancelar paquete" url={`/packages/${modal.cancelPkg.id}/cancel`} onClose={() => setModal(null)} onDone={refresh} />}
    </div>
  );
}

function useSubmit(onDone: () => void, onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    setBusy(true); setError(null);
    try { const r = await fn(); onDone(); onClose(); after?.(r); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return { error, busy, submit };
}

function MoneyInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">$</span>
      <Input type="number" inputMode="decimal" min={0} step="0.01" className="pl-6 tabular-nums" value={value} autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export interface DepositFor { appointmentId: string; amount: number; label: string }

export function PaymentModal({ patientId, balance, deposit, onClose, onDone }: {
  patientId: string; balance: number; deposit?: DepositFor; onClose: () => void; onDone: () => void;
}) {
  const cash = useQuery<{ open: { id: string } | null }>({ queryKey: ['cash-current'], queryFn: () => api('/cash/current') });
  const [f, setF] = useState({ amount: deposit ? String(deposit.amount) : balance > 0 ? String(balance) : '', method: 'TRANSFERENCIA', reference: '', payerName: '',
    notes: deposit ? `Anticipo: ${deposit.label}`.slice(0, 500) : '' });
  const [print, setPrint] = useState(true);
  const { error, busy, submit } = useSubmit(onDone, onClose);
  const needsCash = f.method === 'EFECTIVO' && cash.data && !cash.data.open;
  const amount = Number(f.amount);
  const save = () => submit(() => api<{ id: string }>(`/patients/${patientId}/payments`, { method: 'POST', body: { ...f, amount, ...(deposit ? { appointmentId: deposit.appointmentId } : {}) } }),
    (r) => { if (print) openReceipt(r.id); });
  return (
    <Modal open onClose={onClose} title={deposit ? 'Registrar anticipo' : 'Registrar pago'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!(amount > 0) || !!needsCash} onClick={save}>Registrar {amount > 0 ? money(amount) : ''}</Button></>}>
      {error && <Alert>{error}</Alert>}
      {deposit && <p className="text-sm text-slate-600">Anticipo de la cita {deposit.label}. Queda como saldo a favor y se aplica al cargo de la sesión.</p>}
      <p className="text-sm text-slate-600">Saldo actual: <BalanceBadge balance={balance} /></p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Importe"><MoneyInput value={f.amount} autoFocus onChange={(v) => setF({ ...f, amount: v })} /></Field>
        <Field label="Forma de pago">
          <Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>
            {Object.entries(PAYMENT_METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
      </div>
      {needsCash && <Alert tone="amber">La caja está cerrada. <Link href="/caja" className="font-medium underline">Ábrela</Link> para recibir efectivo.</Alert>}
      {f.method !== 'EFECTIVO' && (
        <Field label={f.method === 'TRANSFERENCIA' ? 'Referencia o clave de rastreo' : f.method.startsWith('TARJETA') ? 'Autorización o últimos 4 dígitos' : 'Referencia'}>
          <Input value={f.reference} maxLength={120} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        </Field>)}
      <Field label="Pagó" hint="Si no es el paciente (madre, padre, tutor, empresa)."><Input value={f.payerName} maxLength={200} onChange={(e) => setF({ ...f, payerName: e.target.value })} /></Field>
      <Field label="Notas"><Input value={f.notes} maxLength={500} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      {!deposit && amount > balance && balance >= 0 && amount > 0 && <p className="text-sm text-sky-800">Quedarán {money(amount - Math.max(balance, 0))} como saldo a favor para las siguientes sesiones.</p>}
      <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} />Abrir el recibo al terminar</label>
    </Modal>
  );
}

function ChargeModal({ patientId, appointment, onClose, onDone }: { patientId: string; appointment: Unbilled | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ description: appointment?.servicio ?? '', amount: '', serviceDate: '' });
  const { error, busy, submit } = useSubmit(onDone, onClose);
  const save = () => submit(() => api(`/patients/${patientId}/charges`, { method: 'POST', body: {
    description: f.description, amount: Number(f.amount), ...(appointment ? { appointmentId: appointment.appointment_id } : f.serviceDate ? { serviceDate: f.serviceDate } : {}) } }));
  return (
    <Modal open onClose={onClose} title={appointment ? 'Cobrar asistencia' : 'Nuevo cargo'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!(Number(f.amount) > 0) || f.description.trim().length < 3} onClick={save}>Agregar cargo</Button></>}>
      {error && <Alert>{error}</Alert>}
      {appointment && <p className="text-sm text-slate-600">{fmtDateTime(appointment.starts_at)} · {appointment.servicio} · {appointment.profesional}</p>}
      <Field label="Concepto"><Input value={f.description} maxLength={200} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Importe"><MoneyInput value={f.amount} autoFocus onChange={(v) => setF({ ...f, amount: v })} /></Field>
        {!appointment && <Field label="Fecha" hint="Hoy si lo dejas vacío."><Input type="date" value={f.serviceDate} onChange={(e) => setF({ ...f, serviceDate: e.target.value })} /></Field>}
      </div>
      {!appointment && <p className="text-xs text-slate-500">Las sesiones a las que el paciente asiste se cobran solas al marcar la cita como «Asistió». Usa esto para otros conceptos.</p>}
    </Modal>
  );
}

function DiscountModal({ charge, onClose, onDone }: { charge: Charge; onClose: () => void; onDone: () => void }) {
  const max = charge.amount - charge.discount;
  const [f, setF] = useState({ amount: '', reason: '' });
  const { error, busy, submit } = useSubmit(onDone, onClose);
  const save = () => submit(() => api(`/charges/${charge.id}/discount`, { method: 'POST', body: { amount: Number(f.amount), reason: f.reason } }));
  return (
    <Modal open onClose={onClose} title={`Descuento: ${charge.description}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!(Number(f.amount) > 0) || Number(f.amount) > max} onClick={save}>Aplicar descuento</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Importe actual {money(max)}. Un descuento no se puede reducir después.</p>
      <div className="flex flex-wrap gap-2">
        {[10, 25, 50, 100].map((pct) => <Button key={pct} size="sm" variant="secondary" onClick={() => setF({ ...f, amount: String(Math.round(max * pct) / 100) })}>{pct}%</Button>)}
      </div>
      <Field label="Descuento"><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /></Field>
      <Field label="Motivo"><Textarea value={f.reason} maxLength={300} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Beca, cortesía, convenio…" /></Field>
    </Modal>
  );
}

function PackageModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const services = useServiceTypes();
  const [f, setF] = useState({ name: '', discipline: 'PSICOLOGIA', serviceTypeId: '', sessionsTotal: '4', price: '', expiresOn: '' });
  const { error, busy, submit } = useSubmit(onDone, onClose);
  const options = (services.data ?? []).filter((s) => s.active && s.discipline === f.discipline);
  const unit = options.find((s) => s.id === f.serviceTypeId)?.price_mxn;
  const regular = unit ? Number(unit) * Number(f.sessionsTotal) : null;
  const save = () => submit(() => api(`/patients/${patientId}/packages`, { method: 'POST', body: {
    name: f.name, discipline: f.discipline, sessionsTotal: Number(f.sessionsTotal), price: Number(f.price),
    ...(f.serviceTypeId ? { serviceTypeId: f.serviceTypeId } : {}), ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}) } }));
  return (
    <Modal open onClose={onClose} title="Vender paquete de sesiones"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={f.name.trim().length < 3 || f.price === ''} onClick={save}>Vender paquete</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Nombre"><Input value={f.name} maxLength={120} placeholder="Paquete 4 sesiones de psicoterapia" onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Disciplina">
          <Select value={f.discipline} onChange={(e) => setF({ ...f, discipline: e.target.value, serviceTypeId: '' })}>
            {Object.entries(DISCIPLINE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </Field>
        <Field label="Servicio que cubre">
          <Select value={f.serviceTypeId} onChange={(e) => setF({ ...f, serviceTypeId: e.target.value })}>
            <option value="">Cualquiera de la disciplina</option>
            {options.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Sesiones"><Input type="number" min={1} max={60} value={f.sessionsTotal} onChange={(e) => setF({ ...f, sessionsTotal: e.target.value })} /></Field>
        <Field label="Precio del paquete" hint={regular ? `Por separado: ${money(regular)}` : undefined}><MoneyInput value={f.price} onChange={(v) => setF({ ...f, price: v })} /></Field>
        <Field label="Vigencia" hint="Opcional."><Input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} /></Field>
      </div>
      <p className="text-xs text-slate-500">El precio se carga hoy a la cuenta. Cada sesión a la que asista se descuenta del paquete en automático hasta agotarlo.</p>
    </Modal>
  );
}

export function ReasonModal({ title, hint, action, url, onClose, onDone }: { title: string; hint: string; action: string; url: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { error, busy, submit } = useSubmit(onDone, onClose);
  return (
    <Modal open onClose={onClose} title={title}
      footer={<><Button variant="secondary" onClick={onClose}>Volver</Button>
        <Button variant="danger" loading={busy} disabled={reason.trim().length < 5} onClick={() => submit(() => api(url, { method: 'POST', body: { reason } }))}>{action}</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">{hint}</p>
      <Field label="Motivo"><Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

