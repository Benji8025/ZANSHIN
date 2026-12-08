'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Pencil } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan } from '@/lib/session';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, PageHeader, Spinner, Table, cx } from '@/components/ui';
import { StatTile } from '@/components/charts';
import { money } from '@/components/billing';

interface Line { chargeId: string; professionalId: string; professional: string; date: string; kind: 'SESION' | 'INASISTENCIA'; patient: string;
  description: string; base: number; pct: number | null; fee: number | null; collected: number; byPackage: boolean }
interface Summary { professionalId: string; professional: string; sessions: number; noShows: number; base: number; fee: number; collected: number;
  missingRate: number; pcts: number[] }
interface Report { month: string; includeNoShows: boolean; own: boolean; summary: Summary[]; lines: Line[];
  totals: { base: number; fee: number; sessions: number; noShows: number } }
interface Rate { id: string; pct: number; valid_from: string; note: string | null; created_by: string }
interface Pro { id: string; name: string; roles: string[]; currentPct: number | null; scheduled: Rate[]; history: Rate[] }

const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const long = (m: string) => `${MONTHS_LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const prevMonth = () => { const t = today(); const d = new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 2, 1)); return d.toISOString().slice(0, 7); };
const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const pctText = (v: number | null) => (v === null ? 'Sin definir' : `${v.toLocaleString('es-MX', { maximumFractionDigits: 2 })} %`);

/**
 * Honorarios: cada profesional recibe el porcentaje que define Dirección sobre el monto fijo de cada sesión.
 * Dirección ve a todos y define porcentajes; cada profesional ve solo lo suyo.
 */
export default function FeesPage() {
  const can = useCan();
  const manage = can('fees:manage');
  const [month, setMonth] = useState(prevMonth);
  const [pro, setPro] = useState<string | null>(null);
  const q = useQuery<Report>({ queryKey: ['fees', month], queryFn: () => api('/fees/report', { query: { month } }) });
  const r = q.data;
  const lines = (r?.lines ?? []).filter((l) => !pro || l.professionalId === pro);
  const mine = r?.own ? r.summary[0] : null;
  return (
    <div className="space-y-5">
      <PageHeader title="Honorarios" subtitle={manage ? 'Porcentaje de cada profesional sobre el monto de sus sesiones' : 'Tus sesiones del mes y tu porcentaje'}
        actions={<div className="flex items-end gap-2">
          <Field label="Mes"><Input type="month" value={month} max={today().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" /></Field>
          <Button variant="secondary" onClick={() => window.open(`/api/fees/report.csv?month=${month}${pro ? `&userId=${pro}` : ''}`, '_blank', 'noopener')}>
            <Download className="size-4" />CSV</Button>
        </div>} />
      {q.isLoading ? <Spinner /> : !r ? <Alert>{errorText(q.error)}</Alert> : <>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatTile hero label={`Honorarios de ${long(r.month)}`} value={money(r.totals.fee)} hint={r.own ? undefined : 'Suma de todos los profesionales'} />
          <StatTile label="Base (monto de las sesiones)" value={money(r.totals.base)} />
          <StatTile label="Sesiones atendidas" value={String(r.totals.sessions)}
            hint={r.includeNoShows ? `${r.totals.noShows} inasistencias cobradas incluidas` : 'Las inasistencias no cuentan'} />
        </div>
        {r.summary.some((s) => s.missingRate > 0) && <Alert tone="amber">
          {r.own ? 'Dirección aún no define tu porcentaje para algunas de estas fechas.' : 'Hay profesionales sin porcentaje definido para algunas fechas: defínelo abajo para calcular sus honorarios.'}</Alert>}
        {mine && <p className="text-sm text-slate-600">Tu porcentaje: {mine.pcts.length ? mine.pcts.map((p) => pctText(p)).join(' y ') : 'sin definir'}.</p>}

        {!r.own && <Card title="Por profesional">
          {!r.summary.length ? <Empty>Sin sesiones en el mes.</Empty> : (
            <Table head={['Profesional', 'Sesiones', 'Inasistencias', 'Base', 'Porcentaje', 'Honorarios', 'Cobrado de esas sesiones']}>
              {r.summary.map((s) => (
                <tr key={s.professionalId} className={cx('cursor-pointer hover:bg-slate-50', pro === s.professionalId && 'bg-teal-50')}
                  onClick={() => setPro(pro === s.professionalId ? null : s.professionalId)}>
                  <td className="px-3 py-2 font-medium text-slate-800">{s.professional}</td>
                  <td className="px-3 py-2 tabular-nums">{s.sessions}</td>
                  <td className="px-3 py-2 tabular-nums">{s.noShows}</td>
                  <td className="px-3 py-2 tabular-nums">{money(s.base)}</td>
                  <td className="px-3 py-2">{s.pcts.map(pctText).join(' / ') || '—'}{s.missingRate > 0 && <span className="ml-1"><Badge tone="amber">{s.missingRate} sin %</Badge></span>}</td>
                  <td className="px-3 py-2 font-medium tabular-nums">{money(s.fee)}</td>
                  <td className="px-3 py-2 tabular-nums text-slate-600">{money(s.collected)}</td>
                </tr>
              ))}
            </Table>
          )}
          <p className="mt-2 text-xs text-slate-500">Base = precio de la sesión menos descuentos; una sesión de paquete vale el precio del paquete entre sus sesiones.
            Se calcula sobre lo atendido aunque aún no se cobre; «cobrado» es informativo. Toca un renglón para ver su detalle.</p>
        </Card>}

        {manage && <RatesCard includeNoShows={r.includeNoShows} onChange={() => q.refetch()} />}

        <Card title={pro ? `Detalle · ${r.summary.find((s) => s.professionalId === pro)?.professional ?? ''}` : 'Detalle'}
          actions={pro ? <Button size="sm" variant="ghost" onClick={() => setPro(null)}>Ver todos</Button> : undefined}>
          {!lines.length ? <Empty>Sin sesiones en el mes.</Empty> : (
            <Table head={[...(r.own || pro ? [] : ['Profesional']), 'Fecha', 'Paciente', 'Concepto', 'Base', '%', 'Honorario']}>
              {lines.map((l) => (
                <tr key={l.chargeId}>
                  {!r.own && !pro && <td className="px-3 py-2">{l.professional}</td>}
                  <td className="whitespace-nowrap px-3 py-2">{fmtDate(l.date)}</td>
                  <td className="px-3 py-2">{l.patient}</td>
                  <td className="px-3 py-2">{l.description}
                    {l.kind === 'INASISTENCIA' && <span className="ml-1"><Badge tone="amber">Inasistencia</Badge></span>}
                    {l.byPackage && <span className="ml-1"><Badge tone="blue">Paquete</Badge></span>}</td>
                  <td className="px-3 py-2 tabular-nums">{money(l.base)}</td>
                  <td className="px-3 py-2">{pctText(l.pct)}</td>
                  <td className="px-3 py-2 tabular-nums">{l.fee === null ? '—' : money(l.fee)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </>}
    </div>
  );
}

function RatesCard({ includeNoShows, onChange }: { includeNoShows: boolean; onChange: () => void }) {
  const q = useQuery<{ includeNoShows: boolean; professionals: Pro[] }>({ queryKey: ['fee-rates'], queryFn: () => api('/fees/rates') });
  const [edit, setEdit] = useState<Pro | null>(null);
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null);
  const refresh = () => { q.refetch(); onChange(); };
  async function toggle(v: boolean) {
    setMsg(null);
    try { await api('/fees/settings', { method: 'PUT', body: { includeNoShows: v } }); refresh(); } catch (e) { setMsg({ tone: 'red', text: errorText(e) }); }
  }
  return (
    <Card title="Porcentajes">
      {msg && <div className="mb-3"><Alert tone={msg.tone}>{msg.text}</Alert></div>}
      <div className="mb-3"><Checkbox label="Las inasistencias cobradas también cuentan para honorarios" checked={includeNoShows} onChange={toggle} />
        <p className="mt-1 text-xs text-slate-500">Por política de la clínica se paga por paciente atendido: déjalo desactivado salvo acuerdo distinto.</p></div>
      {!q.data ? <Spinner /> : !q.data.professionals.length ? <Empty>No hay profesionales registrados.</Empty> : (
        <Table head={['Profesional', 'Porcentaje vigente', 'Próximo cambio', 'Historial', '']}>
          {q.data.professionals.map((p) => (
            <tr key={p.id}>
              <td className="px-3 py-2 font-medium text-slate-800">{p.name}</td>
              <td className="px-3 py-2">{p.currentPct === null ? <Badge tone="amber">Sin definir</Badge> : pctText(p.currentPct)}</td>
              <td className="px-3 py-2 text-sm">{p.scheduled.length ? p.scheduled.map((s) => `${pctText(s.pct)} desde ${fmtDate(s.valid_from)}`).join(', ') : '—'}</td>
              <td className="px-3 py-2 text-xs text-slate-500">{p.history.filter((h) => !p.scheduled.includes(h)).slice(0, 3)
                .map((h) => `${pctText(h.pct)} desde ${fmtDate(h.valid_from)}`).join(' · ') || '—'}</td>
              <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" onClick={() => setEdit(p)}><Pencil className="size-4" />Cambiar</Button></td>
            </tr>
          ))}
        </Table>
      )}
      <p className="mt-2 text-xs text-slate-500">Cada cambio tiene fecha de inicio: no altera los meses ya calculados. Queda en la bitácora.</p>
      {edit && <RateModal pro={edit} onClose={() => setEdit(null)} onDone={() => { refresh(); setMsg({ tone: 'green', text: `Porcentaje de ${edit.name} guardado.` }); }} />}
    </Card>
  );
}

function RateModal({ pro, onClose, onDone }: { pro: Pro; onClose: () => void; onDone: () => void }) {
  const [pct, setPct] = useState(pro.currentPct === null ? '' : String(pro.currentPct));
  const [from, setFrom] = useState(pro.currentPct === null ? `${today().slice(0, 7)}-01` : today());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try { await api('/fees/rates', { method: 'POST', body: { userId: pro.id, pct: Number(pct), validFrom: from, note: note || undefined } }); onDone(); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={`Porcentaje de ${pro.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={pct === '' || !from} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Porcentaje para el profesional" hint="Sobre el monto fijo de cada sesión.">
          <Input type="number" min={0} max={100} step={0.5} value={pct} autoFocus onChange={(e) => setPct(e.target.value)} /></Field>
        <Field label="Aplica a sesiones desde" hint="Si ya hay uno con esa fecha, se corrige.">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      </div>
      <Field label="Nota (opcional)"><Input value={note} maxLength={300} placeholder="p. ej., aumento anual" onChange={(e) => setNote(e.target.value)} /></Field>
      {pct !== '' && <p className="text-sm text-slate-600">De una sesión de $1,000, al profesional le tocan {money(Math.round(10 * Number(pct) * 100) / 100)}.</p>}
    </Modal>
  );
}
