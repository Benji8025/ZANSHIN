'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorText } from '@/lib/api';
import { Alert, Card, Empty, Input, PageHeader, Spinner, Table } from '@/components/ui';
import { BarList, ChartCard, ColumnChart, Legend, SERIES, StatTile } from '@/components/charts';
import { PAYMENT_METHOD, money } from '@/components/billing';
import { DISCIPLINE } from '@/lib/labels';

interface Dashboard {
  month: string;
  kpis: { collected: number; collectedPrev: number; charged: number; chargedPrev: number; attended: number; attendedPrev: number;
    noShowRate: number | null; noShowRatePrev: number | null; cancelled: number; patientsSeen: number; newPatients: number; newPatientsPrev: number;
    receivable: number; invoicedNamed: number; invoicedGlobal: number };
  monthly: { month: string; collected: number; charged: number; attended: number; no_show: number; cancelled: number }[];
  byMethod: { method: string; count: number; total: number }[];
  byProfessional: { profesional: string; discipline: string | null; attended: number; no_show: number; cancelled: number; patients: number; charged: number }[];
  aging: { bucket: string; amount: number; count: number }[];
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MONTHS_LONG = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const short = (m: string) => MONTHS[Number(m.slice(5, 7)) - 1];
const long = (m: string) => `${MONTHS_LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const pct = (v: number | null) => (v === null ? '—' : `${(v * 100).toLocaleString('es-MX', { maximumFractionDigits: 1 })} %`);
const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date());

/** Variación contra el mes anterior, en palabras. */
function delta(cur: number, prev: number, kind: 'money' | 'count' | 'points') {
  const diff = cur - prev;
  const dir = (Math.abs(diff) < 1e-9 ? 0 : diff > 0 ? 1 : -1) as -1 | 0 | 1;
  if (kind === 'points') return { dir, text: dir === 0 ? 'Igual que el mes anterior' : `${diff > 0 ? '+' : '−'}${(Math.abs(diff) * 100).toLocaleString('es-MX', { maximumFractionDigits: 1 })} puntos vs. mes anterior` };
  if (prev === 0) return { dir, text: dir === 0 ? 'Igual que el mes anterior' : 'Sin datos el mes anterior' };
  const p = (diff / prev) * 100;
  return { dir, text: dir === 0 ? 'Igual que el mes anterior' : `${p > 0 ? '+' : '−'}${Math.abs(p).toLocaleString('es-MX', { maximumFractionDigits: 0 })} % vs. mes anterior` };
}

/** Tableros de Dirección: dinero, citas y cartera. Solo cifras agregadas. */
export default function DashboardPage() {
  const [month, setMonth] = useState(thisMonth);
  const q = useQuery<Dashboard>({ queryKey: ['dashboard', month], queryFn: () => api('/reports/dashboard', { query: { month } }) });
  const d = q.data;
  return (
    <>
      <PageHeader title="Tableros" subtitle={`Resumen de ${long(month)}. Solo cifras agregadas, sin datos de pacientes.`}
        actions={<Input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" aria-label="Mes" />} />
      {q.isLoading ? <Spinner /> : !d ? <Alert>{errorText(q.error)}</Alert> : <Body d={d} />}
    </>
  );
}

function Body({ d }: { d: Dashboard }) {
  const k = d.kpis;
  const cats = d.monthly.map((m) => ({ key: m.month, label: short(m.month), long: long(m.month) }));
  const byMonth = (f: (m: Dashboard['monthly'][number]) => Record<string, number>) => Object.fromEntries(d.monthly.map((m) => [m.month, f(m)]));
  const invoiced = k.invoicedNamed + k.invoicedGlobal;
  const apptSeries = [{ key: 'attended', name: 'Asistió' }, { key: 'no_show', name: 'No asistió' }, { key: 'cancelled', name: 'Canceló' }];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile hero label="Cobrado en el mes" value={money(k.collected)} delta={delta(k.collected, k.collectedPrev, 'money')}
          hint={`Generado en cargos: ${money(k.charged)}`} />
        <StatTile label="Por cobrar hoy" value={money(k.receivable)} hint="Cargos pendientes de todos los pacientes" />
        <StatTile label="Facturado del cobro del mes" value={k.collected ? pct(invoiced / k.collected) : '—'}
          hint={`${money(k.invoicedNamed)} a nombre de pacientes · ${money(k.invoicedGlobal)} en la global`} />
        <StatTile label="Sesiones atendidas" value={k.attended.toLocaleString('es-MX')} delta={delta(k.attended, k.attendedPrev, 'count')} />
        <StatTile label="Inasistencia" value={pct(k.noShowRate)} goodWhenUp={false}
          delta={k.noShowRate !== null && k.noShowRatePrev !== null ? delta(k.noShowRate, k.noShowRatePrev, 'points') : null}
          hint="No asistió ÷ (asistió + no asistió)" />
        <StatTile label="Pacientes atendidos" value={k.patientsSeen.toLocaleString('es-MX')} hint={`${k.cancelled} citas canceladas en el mes`} />
        <StatTile label="Pacientes nuevos" value={k.newPatients.toLocaleString('es-MX')} delta={delta(k.newPatients, k.newPatientsPrev, 'count')}
          hint="Primera sesión atendida en el mes" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Cobrado por mes" subtitle="últimos 12 meses"
          chart={<ColumnChart label="Cobrado por mes, últimos 12 meses" money categories={cats} series={[{ key: 'collected', name: 'Cobrado' }]}
            data={byMonth((m) => ({ collected: m.collected }))} />}
          table={<Table head={['Mes', 'Cobrado', 'Cargos generados']}>{d.monthly.map((m) => (
            <tr key={m.month}><td className="px-3 py-1.5">{long(m.month)}</td><td className="px-3 py-1.5 tabular-nums">{money(m.collected)}</td>
              <td className="px-3 py-1.5 tabular-nums">{money(m.charged)}</td></tr>))}</Table>} />
        <ChartCard title="Citas por mes" subtitle="según cómo terminaron"
          legend={<Legend items={apptSeries.map((s, i) => ({ name: s.name, color: SERIES[i] }))} />}
          chart={<ColumnChart label="Citas por mes según cómo terminaron" categories={cats} series={apptSeries}
            data={byMonth((m) => ({ attended: m.attended, no_show: m.no_show, cancelled: m.cancelled }))} />}
          table={<Table head={['Mes', 'Asistió', 'No asistió', 'Canceló']}>{d.monthly.map((m) => (
            <tr key={m.month}><td className="px-3 py-1.5">{long(m.month)}</td>{[m.attended, m.no_show, m.cancelled].map((v, i) =>
              <td key={i} className="px-3 py-1.5 tabular-nums">{v}</td>)}</tr>))}</Table>} />
        <ChartCard title="Cobrado por forma de pago" subtitle={long(d.month)}
          chart={d.byMethod.length ? <BarList label="Cobrado por forma de pago" money
            rows={d.byMethod.map((r) => ({ label: PAYMENT_METHOD[r.method], value: r.total, detail: `${r.count} ${r.count === 1 ? 'pago' : 'pagos'}` }))} />
            : <Empty>Sin cobros en el mes.</Empty>}
          table={<Table head={['Forma de pago', 'Pagos', 'Importe']}>{d.byMethod.map((r) => (
            <tr key={r.method}><td className="px-3 py-1.5">{PAYMENT_METHOD[r.method]}</td><td className="px-3 py-1.5 tabular-nums">{r.count}</td>
              <td className="px-3 py-1.5 tabular-nums">{money(r.total)}</td></tr>))}</Table>} />
        <ChartCard title="Cartera por antigüedad" subtitle="lo pendiente hoy"
          chart={k.receivable > 0 ? <BarList label="Cartera por antigüedad del cargo" money
            rows={d.aging.map((r) => ({ label: r.bucket, value: r.amount, detail: `${r.count} ${r.count === 1 ? 'cargo' : 'cargos'}` }))} />
            : <Empty>No hay saldos pendientes.</Empty>}
          table={<Table head={['Antigüedad', 'Cargos', 'Importe']}>{d.aging.map((r) => (
            <tr key={r.bucket}><td className="px-3 py-1.5">{r.bucket}</td><td className="px-3 py-1.5 tabular-nums">{r.count}</td>
              <td className="px-3 py-1.5 tabular-nums">{money(r.amount)}</td></tr>))}</Table>} />
      </div>

      <Card title={`Por profesional · ${long(d.month)}`}>
        {!d.byProfessional.length ? <Empty>Sin citas en el mes.</Empty> : (
          <Table head={['Profesional', 'Atendidas', 'No asistió', 'Canceló', 'Inasistencia', 'Pacientes', 'Cargos generados']}>
            {d.byProfessional.map((p) => (
              <tr key={p.profesional}>
                <td className="px-3 py-2"><span className="font-medium text-slate-800">{p.profesional}</span>
                  {p.discipline && <span className="ml-2 text-xs text-slate-500">{DISCIPLINE[p.discipline]}</span>}</td>
                <td className="px-3 py-2 tabular-nums">{p.attended}</td>
                <td className="px-3 py-2 tabular-nums">{p.no_show}</td>
                <td className="px-3 py-2 tabular-nums">{p.cancelled}</td>
                <td className="px-3 py-2 tabular-nums">{pct(p.attended + p.no_show ? p.no_show / (p.attended + p.no_show) : null)}</td>
                <td className="px-3 py-2 tabular-nums">{p.patients}</td>
                <td className="px-3 py-2 tabular-nums">{money(p.charged)}</td>
              </tr>
            ))}
          </Table>
        )}
        <p className="mt-2 text-xs text-slate-500">Los cargos generados no son honorarios: el esquema de pago a profesionales está por definirse. Montos en pesos, IVA incluido.</p>
      </Card>
    </div>
  );
}
