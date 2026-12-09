'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { Card, cx } from '@/components/ui';

/**
 * Gráficas de los tableros, en SVG propio. Paleta categórica validada (orden fijo, nunca rotado):
 * azul, naranja, aqua. Marcas delgadas, extremo redondeado de 4px, hueco de 2px entre segmentos,
 * rejilla de 1px, texto siempre en tintas de texto, tooltip al pasar y vista de tabla.
 */
export const SERIES = ['#257de0', '#f47230', '#00b894'] as const;
const GRID = '#e5e7eb', TEXT = '#0f172a', TEXT2 = '#64748b', SURFACE = '#ffffff';

export const compact = (v: number, money = false) => {
  const abs = Math.abs(v);
  const s = abs >= 1_000_000 ? `${+(v / 1_000_000).toFixed(1)}M` : abs >= 10_000 ? `${+(v / 1000).toFixed(1)}K` : v.toLocaleString('es-MX', { maximumFractionDigits: 0 });
  return money ? `$${s}` : s;
};

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Ticks limpios (0, 1,000, 2,000…) para un máximo dado. */
function ticks(max: number, count = 4) {
  if (max <= 0) return [0, 1];
  const raw = max / count, pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.001; v += step) out.push(v);
  if (out.at(-1)! < max) out.push(out.at(-1)! + step);
  return out;
}

/** Columna con extremo de datos redondeado (4px) y base cuadrada. */
const colPath = (x: number, y: number, w: number, h: number, round: boolean) => {
  if (h <= 0) return '';
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

export function Legend({ items }: { items: { name: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {items.map((i) => <li key={i.name} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: i.color }} />{i.name}</li>)}
    </ul>
  );
}

export interface ColumnSeries { key: string; name: string }

/** Columnas por periodo; con varias series se apilan en orden fijo. */
export function ColumnChart({ categories, series, data, money, height = 220, label }: {
  categories: { key: string; label: string; long: string }[]; series: ColumnSeries[];
  data: Record<string, Record<string, number>>; money?: boolean; height?: number; label: string;
}) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const padL = 48, padB = 24, padT = 18;
  const totals = categories.map((c) => series.reduce((s, x) => s + (data[c.key]?.[x.key] ?? 0), 0));
  const t = ticks(Math.max(...totals, 0));
  const top = t.at(-1)!;
  const plotW = Math.max(width - padL, 0), plotH = height - padB - padT;
  const band = categories.length ? plotW / categories.length : 0;
  const bw = Math.min(24, band * 0.6);
  const y = (v: number) => padT + plotH - (v / top) * plotH;
  const fmt = (v: number) => (money ? `$${v.toLocaleString('es-MX', { maximumFractionDigits: 0 })}` : v.toLocaleString('es-MX'));
  const last = categories.length - 1;
  const maxIdx = totals.indexOf(Math.max(...totals));
  return (
    <div ref={ref} className="relative" role="img" aria-label={label}>
      {width > 0 && (
        <svg width={width} height={height} className="block overflow-visible">
          {t.map((v) => (
            <g key={v}>
              <line x1={padL} x2={width} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth={1} />
              <text x={padL - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={11} fill={TEXT2} className="tabular-nums">{compact(v, money)}</text>
            </g>
          ))}
          {categories.map((c, i) => {
            const x = padL + i * band + (band - bw) / 2;
            let acc = 0;
            const segs = series.map((s, si) => ({ s, si, v: data[c.key]?.[s.key] ?? 0 })).filter((g) => g.v > 0);
            return (
              <g key={c.key}>
                {segs.map((g, k) => {
                  const y0 = y(acc), y1 = y(acc + g.v);
                  acc += g.v;
                  const isTop = k === segs.length - 1;
                  // 2px de superficie entre segmentos apilados.
                  const gap = k > 0 ? 2 : 0;
                  return <path key={g.s.key} d={colPath(x, y1, bw, Math.max(y0 - y1 - gap, 0), isTop)} fill={SERIES[g.si]}
                    opacity={hover === null || hover === i ? 1 : 0.45} />;
                })}
                {series.length === 1 && (i === last || i === maxIdx) && totals[i] > 0 && (
                  <text x={x + bw / 2} y={y(totals[i]) - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill={TEXT}>{compact(totals[i], money)}</text>)}
                <text x={x + bw / 2} y={height - 6} textAnchor="middle" fontSize={11} fill={i === last ? TEXT : TEXT2} fontWeight={i === last ? 600 : 400}>{c.label}</text>
                {/* zona de hover: toda la banda, más grande que la marca */}
                <rect x={padL + i * band} y={padT} width={band} height={plotH} fill="transparent" tabIndex={0}
                  aria-label={`${c.long}: ${series.map((s) => `${s.name} ${fmt(data[c.key]?.[s.key] ?? 0)}`).join(', ')}`}
                  onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                  className="outline-none" />
              </g>
            );
          })}
          <line x1={padL} x2={width} y1={y(0)} y2={y(0)} stroke="#cbd5e1" strokeWidth={1} />
        </svg>
      )}
      {hover !== null && width > 0 && (
        <Tooltip x={Math.min(Math.max(padL + hover * band + band / 2, 90), width - 90)} y={padT}>
          <p className="font-medium text-slate-900">{categories[hover].long}</p>
          {series.map((s, si) => (
            <p key={s.key} className="flex items-center justify-between gap-4 tabular-nums">
              <span className="inline-flex items-center gap-1.5 text-slate-600">{series.length > 1 && <span className="size-2 rounded-sm" style={{ background: SERIES[si] }} />}{s.name}</span>
              <span className="text-slate-900">{fmt(data[categories[hover].key]?.[s.key] ?? 0)}</span>
            </p>
          ))}
          {series.length > 1 && <p className="flex justify-between gap-4 border-t border-slate-100 pt-1 tabular-nums"><span className="text-slate-600">Total</span><span>{fmt(totals[hover])}</span></p>}
        </Tooltip>
      )}
    </div>
  );
}

/** Barras horizontales de una sola serie, con el valor en la punta. */
export function BarList({ rows, money, label }: { rows: { label: string; value: number; detail?: string }[]; money?: boolean; label: string }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const labelW = 128, valueW = 76, rowH = 34, bh = 16;
  const max = Math.max(...rows.map((r) => r.value), 0) || 1;
  const plotW = Math.max(width - labelW - valueW, 0);
  const fmt = (v: number) => (money ? `$${v.toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}` : v.toLocaleString('es-MX'));
  return (
    <div ref={ref} className="relative" role="img" aria-label={label}>
      {width > 0 && (
        <svg width={width} height={rows.length * rowH} className="block">
          {rows.map((r, i) => {
            const w = (r.value / max) * plotW, yy = i * rowH + (rowH - bh) / 2;
            const rr = Math.min(4, w / 2);
            return (
              <g key={r.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} tabIndex={0} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                aria-label={`${r.label}: ${fmt(r.value)}${r.detail ? `, ${r.detail}` : ''}`} className="outline-none">
                <rect x={0} y={i * rowH} width={width} height={rowH} fill="transparent" />
                <text x={0} y={i * rowH + rowH / 2} dy="0.32em" fontSize={12} fill={TEXT}>{r.label}</text>
                {w > 0 && <path d={`M${labelW},${yy}H${labelW + w - rr}Q${labelW + w},${yy} ${labelW + w},${yy + rr}V${yy + bh - rr}Q${labelW + w},${yy + bh} ${labelW + w - rr},${yy + bh}H${labelW}Z`}
                  fill={SERIES[0]} opacity={hover === null || hover === i ? 1 : 0.45} />}
                <text x={labelW + w + 6} y={i * rowH + rowH / 2} dy="0.32em" fontSize={12} fontWeight={600} fill={TEXT} className="tabular-nums">{compact(r.value, money)}</text>
              </g>
            );
          })}
        </svg>
      )}
      {hover !== null && rows[hover].detail && (
        <Tooltip x={Math.min(labelW + 90, width - 90)} y={hover * rowH + rowH}>
          <p className="font-medium text-slate-900">{rows[hover].label}</p>
          <p className="tabular-nums text-slate-700">{fmt(rows[hover].value)} · {rows[hover].detail}</p>
        </Tooltip>
      )}
    </div>
  );
}

function Tooltip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute z-10 min-w-36 -translate-x-1/2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg"
      style={{ left: x, top: y, background: SURFACE }}>{children}</div>
  );
}

/** Tarjeta de gráfica con alternancia a tabla (la tabla es la vista accesible). */
export function ChartCard({ title, subtitle, legend, chart, table }: { title: string; subtitle?: string; legend?: ReactNode; chart: ReactNode; table: ReactNode }) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card title={<span>{title}{subtitle && <span className="ml-2 text-xs font-normal text-slate-500">{subtitle}</span>}</span>}
      actions={<button className="text-xs font-medium text-teal-800 underline-offset-2 hover:underline" onClick={() => setAsTable(!asTable)}>{asTable ? 'Ver gráfica' : 'Ver tabla'}</button>}>
      {legend && !asTable && <div className="mb-3">{legend}</div>}
      {asTable ? table : chart}
    </Card>
  );
}

/** Cifra con su variación contra el mes anterior; el color dice si el cambio es bueno o malo (con flecha y texto). */
export function StatTile({ label, value, delta, goodWhenUp = true, hint, hero }: {
  label: string; value: string; delta?: { text: string; dir: -1 | 0 | 1 } | null; goodWhenUp?: boolean; hint?: string; hero?: boolean;
}) {
  const good = delta ? (delta.dir === 0 ? null : (delta.dir > 0) === goodWhenUp) : null;
  const Icon = !delta || delta.dir === 0 ? Minus : delta.dir > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <div className={cx('rounded-lg border border-slate-200 bg-white p-4 shadow-xs', hero && 'sm:col-span-2')}>
      <p className="text-sm text-slate-600">{label}</p>
      <p className={cx('mt-1 font-semibold text-slate-900', hero ? 'text-5xl' : 'text-2xl')}>{value}</p>
      {delta && (
        <p className={cx('mt-1 inline-flex items-center gap-1 text-xs', good === null ? 'text-slate-500' : good ? 'text-emerald-700' : 'text-red-700')}>
          <Icon className="size-3.5" aria-hidden />{delta.text}
        </p>
      )}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
