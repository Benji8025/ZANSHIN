'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, ClipboardList, FilePen, FileText, Paperclip, PenLine, Plus, Trash2, TriangleAlert, Upload } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useMe } from '@/lib/session';
import { REPORT_FIELDS, fmtDateTime, fmtDay, localDate, type Tone } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Textarea, cx } from '@/components/ui';
import { CancelModal } from '@/components/medication';
import { ACCEPT, MAX_MB, kb, toBase64 } from '@/components/studies';

interface Option { label: string; value: number }
interface Band { max: number; label: string; tone: Tone }
interface Instrument { code: string; name: string; description: string; instructions: string; items: { text: string; options: Option[] }[];
  category: 'TAMIZAJE' | 'TCC' | 'TERCERA_GENERACION'; population: string; minScore?: number; maxScore: number; bands?: Band[];
  higherIsBetter?: boolean; aggregate?: 'SUMA' | 'PROMEDIO'; hasTotal?: boolean; reverse?: number[]; reference: string }
const CATEGORY: Record<Instrument['category'], string> = {
  TAMIZAJE: 'Tamizaje', TCC: 'Terapia cognitivo-conductual', TERCERA_GENERACION: 'Terapias de tercera generación (ACT, compasión, mindfulness)' };
interface PFile { id: string; filename: string; mime_type: string; size_bytes: number; created_at: string }
interface Result {
  id: string; instrumento: string | null; nombre: string; fecha: string; puntaje: number | null; minimo: number; maximo: number | null;
  severidad: string | null; tono: Tone | null; alertas: string[]; respuestas: number[] | null; notas: string | null;
  subescalas: { name: string; score: string; severity?: string }[]; interpretacion: string | null; aplicadaPor: string; aplicadaPorId: string;
  status: 'VALIDA' | 'ANULADA'; anulada: { en: string; por: string; motivo: string } | null; archivos: PFile[];
}
interface ReportRow { id: string; title: string; status: 'BORRADOR' | 'FIRMADA'; folio: string | null; signed_at: string | null;
  updated_at: string; author_id: string; autor: string }

const useInstruments = () => useQuery<Instrument[]>({ queryKey: ['instruments'], queryFn: () => api('/psychometrics/instruments'), staleTime: Infinity });

/** Evaluación: pruebas (las ve todo el equipo, D5) e informes firmados. */
export function EvaluationSection({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const me = useMe();
  const q = useQuery<{ puedeAplicar: boolean; resultados: Result[] }>({ queryKey: ['psychometrics', patientId],
    queryFn: () => api(`/patients/${patientId}/psychometrics`) });
  const reports = useQuery<{ puedeEscribir: boolean; informes: ReportRow[] }>({ queryKey: ['reports', patientId],
    queryFn: () => api(`/patients/${patientId}/reports`) });
  const instruments = useInstruments();
  const [modal, setModal] = useState<null | 'apply' | { void: Result } | { report: string | null }>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['psychometrics', patientId] });
  const refreshReports = () => qc.invalidateQueries({ queryKey: ['reports', patientId] });

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const d = q.data;
  const valid = d.resultados.filter((r) => r.status === 'VALIDA');
  const trends = (instruments.data ?? []).filter((i) => i.hasTotal !== false).map((i) => ({ inst: i, points: valid.filter((r) => r.instrumento === i.code && r.puntaje !== null)
    .map((r) => ({ fecha: r.fecha, puntaje: r.puntaje!, severidad: r.severidad })).reverse() })).filter((t) => t.points.length >= 2);

  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-slate-900">Pruebas psicométricas</h2>
            <p className="text-sm text-slate-600">Las ve todo el equipo tratante. Las del catálogo (tamizaje, TCC y tercera generación) las califica el sistema; otras pruebas se registran con su resultado.</p>
          </div>
          {d.puedeAplicar && <Button onClick={() => setModal('apply')}><ClipboardList className="size-4" />Registrar prueba</Button>}
        </div>
        {trends.length > 0 && (
          <div className="grid gap-4 lg:grid-cols-2">
            {trends.map((t) => <Card key={t.inst.code} title={`Evolución ${t.inst.name.split(' · ')[0]}`}><TrendChart inst={t.inst} points={t.points} /></Card>)}
          </div>
        )}
        {!d.resultados.length ? <Empty>No hay pruebas registradas.</Empty> : d.resultados.map((r) => (
          <ResultCard key={r.id} r={r} inst={instruments.data?.find((i) => i.code === r.instrumento)}
            canEdit={d.puedeAplicar} canVoid={r.status === 'VALIDA' && (r.aplicadaPorId === me.id || me.roles.includes('DIRECCION'))}
            onVoid={() => setModal({ void: r })} onChanged={refresh} />
        ))}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-slate-900">Informes de evaluación</h2>
            <p className="text-sm text-slate-600">El borrador solo lo ve quien lo redacta. Una vez firmado lo ve el equipo tratante y ya no cambia.</p>
          </div>
          {reports.data?.puedeEscribir && <Button onClick={() => setModal({ report: null })}><Plus className="size-4" />Nuevo informe</Button>}
        </div>
        {reports.isLoading ? <Spinner /> : !reports.data?.informes.length ? <Empty>No hay informes.</Empty> : (
          <Card>
            <ul className="divide-y divide-slate-100">
              {reports.data.informes.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{r.title}</p>
                    <p className="text-xs text-slate-500">
                      {r.status === 'FIRMADA' ? <>Firmado {fmtDateTime(r.signed_at!)} · <span className="font-mono">{r.folio}</span></> : <>Borrador · actualizado {fmtDateTime(r.updated_at)}</>} · {r.autor}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    {r.status === 'FIRMADA' ? <>
                      <Badge tone="green">Firmado</Badge>
                      <Button size="sm" variant="secondary" onClick={() => window.open(`/api/reports/${r.id}/pdf`, '_blank', 'noopener')}><FileText className="size-4" />PDF</Button>
                    </> : <>
                      <Badge tone="slate">Borrador</Badge>
                      <Button size="sm" variant="secondary" onClick={() => setModal({ report: r.id })}><FilePen className="size-4" />Continuar</Button>
                    </>}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </section>

      {modal === 'apply' && <ApplyModal patientId={patientId} instruments={instruments.data ?? []} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'void' in modal && <CancelModal title={`Anular ${modal.void.nombre}`}
        hint="El resultado no se borra: queda marcado como anulado, con tu nombre y el motivo, y deja de contar en la evolución."
        url={`/psychometrics/${modal.void.id}/void`} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'report' in modal && <ReportEditor patientId={patientId} reportId={modal.report}
        results={valid} onClose={() => setModal(null)} onChanged={refreshReports} />}
    </div>
  );
}

// --- Resultados -----------------------------------------------------------
function ResultCard({ r, inst, canEdit, canVoid, onVoid, onChanged }:
  { r: Result; inst?: Instrument; canEdit: boolean; canVoid: boolean; onVoid: () => void; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const voided = r.status === 'ANULADA';
  async function attach(file?: File) {
    if (!file) return;
    if (!ACCEPT.split(',').includes(file.type)) return setError('Solo se aceptan PDF, JPG o PNG');
    if (file.size > MAX_MB * 1024 * 1024) return setError(`El archivo pesa más de ${MAX_MB} MB`);
    setBusy(true); setError(null);
    try {
      await api(`/psychometrics/${r.id}/files`, { method: 'POST', body: { filename: file.name, mimeType: file.type, dataBase64: await toBase64(file) } });
      onChanged();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Card className={voided ? 'opacity-70' : undefined}
      title={<span className="flex flex-wrap items-center gap-2"><span className={voided ? 'line-through' : undefined}>{r.nombre}</span>
        {r.severidad && <Badge tone={r.tono ?? 'slate'}>{r.severidad}</Badge>}{voided && <Badge tone="red">Anulada</Badge>}</span>}
      actions={canVoid && <Button size="sm" variant="ghost" onClick={onVoid}><Ban className="size-4" />Anular</Button>}>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
        {r.puntaje !== null && (
          <p className="text-2xl font-semibold tabular-nums text-slate-900">{r.puntaje}
            {r.maximo !== null && <span className="text-sm font-normal text-slate-500"> ({r.minimo}–{r.maximo})</span>}</p>
        )}
        <p className="text-xs text-slate-500">Aplicada el {fmtDay(r.fecha)} · {r.aplicadaPor}</p>
      </div>
      {r.alertas.length > 0 && !voided && (
        <div className="mt-2"><Alert tone="amber"><TriangleAlert className="mr-1 inline size-4" />{r.alertas.join(' · ')}</Alert></div>
      )}
      {r.subescalas.length > 0 && (
        <p className="mt-2 text-sm text-slate-700">{r.subescalas.map((s) => <span key={s.name} className="mr-3"><span className="text-slate-500">{s.name}:</span> {s.score}{s.severity ? ` (${s.severity})` : ''}</span>)}</p>
      )}
      {r.interpretacion && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-800">{r.interpretacion}</p>}
      {r.notas && <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700"><span className="font-medium">Notas: </span>{r.notas}</p>}
      {r.anulada && <p className="mt-2 text-sm text-red-700">Anulada {fmtDateTime(r.anulada.en)} por {r.anulada.por}: {r.anulada.motivo}</p>}
      {r.respuestas && inst && (
        <button className="mt-2 text-xs font-medium text-teal-800 hover:underline" onClick={() => setOpen(!open)}>
          {open ? 'Ocultar respuestas' : 'Ver respuestas'}
        </button>
      )}
      {open && r.respuestas && inst && (
        <ol className="mt-2 space-y-1 text-sm">
          {inst.items.map((it, i) => (
            <li key={i} className="flex justify-between gap-4 border-b border-slate-100 pb-1">
              <span className="text-slate-700">{i + 1}. {it.text}</span>
              <span className="shrink-0 text-slate-900">{it.options.find((o) => o.value === r.respuestas![i])?.label ?? r.respuestas![i]}</span>
            </li>
          ))}
        </ol>
      )}
      {(r.archivos.length > 0 || (canEdit && !voided)) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {r.archivos.map((f) => (
            <a key={f.id} href={`/api/psychometric-files/${f.id}`} target="_blank" rel="noopener" title={`Subido ${fmtDateTime(f.created_at)}`}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50">
              <Paperclip className="size-3.5" />{f.filename} <span className="text-slate-400">({kb(f.size_bytes)})</span>
            </a>
          ))}
          {canEdit && !voided && (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50">
              <Upload className="size-3.5" />{busy ? 'Subiendo…' : 'Adjuntar protocolo'}
              <input type="file" accept={ACCEPT} className="sr-only" disabled={busy} onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
    </Card>
  );
}

/** Puntaje en el tiempo, sobre las bandas del instrumento (si las tiene). Una sola serie. */
function TrendChart({ inst, points }: { inst: Instrument; points: { fecha: string; puntaje: number; severidad: string | null }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 520, H = 180, L = 32, R = 12, T = 10, B = 26;
  const min = inst.minScore ?? 0, max = inst.maxScore;
  const x = (i: number) => L + (points.length === 1 ? 0 : (i * (W - L - R)) / (points.length - 1));
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B);
  const BAND: Record<Tone, string> = { green: '#ecfdf5', blue: '#eff6ff', amber: '#fffbeb', red: '#fef2f2', slate: '#f8fafc', violet: '#f5f3ff' };
  const bands = (inst.bands ?? []).map((b, i, all) => ({ ...b, lo: i === 0 ? min : all[i - 1].max }));
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Evolución del puntaje de ${inst.name}`}>
        {bands.map((b) => (
          <g key={b.label}>
            <rect x={L} width={W - L - R} y={y(b.max)} height={y(b.lo) - y(b.max)} fill={BAND[b.tone]} />
            <text x={W - R - 4} y={y(b.max) + 11} textAnchor="end" className="fill-slate-400 text-[9px]">{b.label}</text>
          </g>
        ))}
        {[min, max].map((v) => <text key={v} x={L - 6} y={y(v) + 3} textAnchor="end" className="fill-slate-500 text-[10px]">{v}</text>)}
        <line x1={L} x2={W - R} y1={y(min)} y2={y(min)} stroke="#cbd5e1" />
        <polyline fill="none" stroke="#0f766e" strokeWidth={2} strokeLinejoin="round" points={points.map((p, i) => `${x(i)},${y(p.puntaje)}`).join(' ')} />
        {points.map((p, i) => (
          <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
            <circle cx={x(i)} cy={y(p.puntaje)} r={14} fill="transparent" />
            <circle cx={x(i)} cy={y(p.puntaje)} r={hover === i ? 5.5 : 4} fill="#0f766e" stroke="#fff" strokeWidth={2} />
            {(i === 0 || i === points.length - 1) && (
              <text x={x(i)} y={H - 8} textAnchor={i === 0 ? 'start' : 'end'} className="fill-slate-500 text-[10px]">{fmtDay(p.fecha)}</text>
            )}
          </g>
        ))}
      </svg>
      {inst.higherIsBetter && <p className="text-xs text-slate-500">En esta escala, un puntaje más alto es mejor.</p>}
      {hover !== null && (
        <div className="pointer-events-none absolute rounded-md border border-slate-200 bg-white px-2 py-1 text-xs shadow-sm"
          style={{ left: `${(x(hover) / W) * 100}%`, top: `${(y(points[hover].puntaje) / H) * 100}%`, transform: 'translate(-50%, -120%)' }}>
          <p className="font-medium text-slate-900">{points[hover].puntaje}{points[hover].severidad ? ` · ${points[hover].severidad}` : ''}</p>
          <p className="text-slate-500">{fmtDay(points[hover].fecha)}</p>
        </div>
      )}
    </div>
  );
}

function ApplyModal({ patientId, instruments, onClose, onDone }: { patientId: string; instruments: Instrument[]; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState(instruments[0]?.code ?? 'OTRA');
  const [date, setDate] = useState(localDate());
  const [answers, setAnswers] = useState<(number | null)[]>([]);
  const [notes, setNotes] = useState('');
  const [other, setOther] = useState({ name: '', total: '', classification: '', interpretation: '' });
  const [subs, setSubs] = useState<{ name: string; score: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ puntaje: number | null; severidad: string | null; alertas: string[] } | null>(null);
  const inst = instruments.find((i) => i.code === code);
  const pending = inst ? inst.items.length - answers.filter((a) => a !== null && a !== undefined).length : 0;

  async function save() {
    setBusy(true); setError(null);
    try {
      if (inst) {
        if (pending) throw new Error(`Faltan ${pending} respuesta(s)`);
        setDone(await api(`/patients/${patientId}/psychometrics`, { method: 'POST',
          body: { mode: 'CALIFICADA', instrument: inst.code, administeredOn: date, answers, notes: notes || undefined } }));
        onDone();
      } else {
        await api(`/patients/${patientId}/psychometrics`, { method: 'POST', body: { mode: 'CAPTURADA', instrumentName: other.name, administeredOn: date,
          totalScore: other.total === '' ? undefined : Number(other.total), classification: other.classification || undefined,
          subscales: subs.filter((s) => s.name && s.score), interpretation: other.interpretation } });
        onDone(); onClose();
      }
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  if (done) {
    return (
      <Modal open onClose={onClose} title="Prueba registrada" footer={<Button onClick={onClose}>Listo</Button>}>
        <p className="text-sm text-slate-700">{done.puntaje !== null && <>Puntaje: <span className="text-lg font-semibold">{done.puntaje}</span></>}
          {done.severidad && <>{done.puntaje !== null && ' · '}{done.severidad}</>}{done.puntaje === null && !done.severidad && 'Guardada.'}</p>
        {done.alertas.length > 0 && <Alert tone="amber"><TriangleAlert className="mr-1 inline size-4" />{done.alertas.join(' · ')}.
          Se avisó al equipo tratante. Valora el riesgo en esta misma sesión y regístralo en la nota.</Alert>}
      </Modal>
    );
  }
  return (
    <Modal open wide onClose={onClose} title="Registrar prueba"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Field label="Prueba">
          <Select value={code} onChange={(e) => { setCode(e.target.value); setAnswers([]); }} className="w-96">
            {(Object.keys(CATEGORY) as Instrument['category'][]).map((c) => (
              <optgroup key={c} label={CATEGORY[c]}>
                {instruments.filter((i) => i.category === c).map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
              </optgroup>
            ))}
            <optgroup label="Otras"><option value="OTRA">Otra prueba (registrar resultado)</option></optgroup>
          </Select>
        </Field>
        <Field label="Fecha de aplicación"><Input type="date" className="w-44" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      {inst ? <>
        <p className="text-sm text-slate-600">{inst.description} <span className="text-slate-500">· Población: {inst.population}</span></p>
        <p className="rounded-md bg-slate-50 p-2 text-sm font-medium text-slate-800">{inst.instructions}</p>
        <ol className="space-y-3">
          {inst.items.map((it, i) => (
            <li key={`${inst.code}-${i}`}>
              <p className="text-sm text-slate-900">{i + 1}. {it.text}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {it.options.map((o) => (
                  <button key={o.value} type="button" onClick={() => setAnswers((a) => { const n = [...a]; n[i] = o.value; return n; })}
                    className={cx('rounded-md border px-2 py-1 text-xs', answers[i] === o.value ? 'border-teal-700 bg-teal-50 text-teal-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50')}>
                    {o.label}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
        <p className="text-sm text-slate-700">{pending > 0 ? <>Faltan {pending} respuesta(s).</> : <>Todas las respuestas capturadas.</>}
          <span className="text-slate-500"> El puntaje{inst.reverse?.length ? ' (con reactivos inversos)' : ''}{inst.hasTotal === false ? ' por subescala' : ''} lo calcula el sistema al guardar.</span></p>
        <Field label="Notas (opcional)"><Textarea value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} /></Field>
        <p className="text-xs text-slate-500">Referencia: {inst.reference}</p>
        <p className="text-xs text-slate-500">La redacción en español debe coincidir con la versión validada citada; si en tu práctica usas otra, regístrala como «Otra prueba».</p>
      </> : <>
        <p className="text-sm text-slate-600">Para pruebas con derechos de autor (BDI-II, MMPI-2, WAIS, etc.): aplica el protocolo oficial, registra aquí el resultado y adjunta el protocolo escaneado.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Nombre de la prueba" className="sm:col-span-3"><Input value={other.name} maxLength={160} onChange={(e) => setOther({ ...other, name: e.target.value })} /></Field>
          <Field label="Puntaje total (opcional)"><Input type="number" value={other.total} onChange={(e) => setOther({ ...other, total: e.target.value })} /></Field>
          <Field label="Clasificación (opcional)" className="sm:col-span-2"><Input value={other.classification} maxLength={80} onChange={(e) => setOther({ ...other, classification: e.target.value })} /></Field>
        </div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-700">Subescalas</p>
          {subs.map((s, i) => (
            <div key={i} className="flex gap-2">
              <Input placeholder="Escala" value={s.name} maxLength={80} onChange={(e) => setSubs(subs.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
              <Input placeholder="Puntaje" className="w-32" value={s.score} maxLength={40} onChange={(e) => setSubs(subs.map((x, j) => j === i ? { ...x, score: e.target.value } : x))} />
              <Button variant="ghost" size="sm" onClick={() => setSubs(subs.filter((_, j) => j !== i))} aria-label="Quitar"><Trash2 className="size-4" /></Button>
            </div>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setSubs([...subs, { name: '', score: '' }])}><Plus className="size-4" />Agregar subescala</Button>
        </div>
        <Field label="Interpretación"><Textarea rows={5} value={other.interpretation} maxLength={8000} onChange={(e) => setOther({ ...other, interpretation: e.target.value })} /></Field>
      </>}
      <p className="text-xs text-slate-500">Se guarda cifrado. Lo ve todo el equipo tratante y Dirección.</p>
    </Modal>
  );
}

// --- Informes ---------------------------------------------------------------
interface ReportDetail { id: string; titulo: string; status: string; folio: string | null; contenido: Record<string, string>; pruebas: string[]; editable: boolean }

function ReportEditor({ patientId, reportId, results, onClose, onChanged }:
  { patientId: string; reportId: string | null; results: Result[]; onClose: () => void; onChanged: () => void }) {
  const [id, setId] = useState(reportId);
  const existing = useQuery<ReportDetail>({ queryKey: ['report', id], queryFn: () => api(`/reports/${id}`), enabled: !!reportId });
  const [draft, setDraft] = useState<{ title: string; content: Record<string, string>; resultIds: string[] } | null>(reportId ? null : {
    title: 'Informe de evaluación psicológica', content: Object.fromEntries(REPORT_FIELDS.map((f) => [f.key, ''])), resultIds: [] });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'save' | 'sign' | 'delete'>(null);
  const [confirmSign, setConfirmSign] = useState(false);
  const [saved, setSaved] = useState(false);
  if (!draft && existing.data) {
    setDraft({ title: existing.data.titulo, content: { ...Object.fromEntries(REPORT_FIELDS.map((f) => [f.key, ''])), ...existing.data.contenido },
      resultIds: existing.data.pruebas });
  }

  async function persist(): Promise<string> {
    const body = { title: draft!.title, content: draft!.content, resultIds: draft!.resultIds };
    let current = id;
    if (current) await api(`/reports/${current}`, { method: 'PATCH', body });
    else { current = (await api<{ id: string }>(`/patients/${patientId}/reports`, { method: 'POST', body })).id; setId(current); }
    onChanged();
    return current;
  }
  async function save() {
    setBusy('save'); setError(null);
    try { await persist(); setSaved(true); } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }
  async function sign() {
    setBusy('sign'); setError(null);
    try {
      const reportIdNow = await persist();
      await api(`/reports/${reportIdNow}/sign`, { method: 'POST' });
      onChanged(); onClose();
      window.open(`/api/reports/${reportIdNow}/pdf`, '_blank', 'noopener');
    } catch (e) { setError(errorText(e)); setConfirmSign(false); } finally { setBusy(null); }
  }
  async function remove() {
    if (!id) return onClose();
    setBusy('delete'); setError(null);
    try { await api(`/reports/${id}`, { method: 'DELETE' }); onChanged(); onClose(); } catch (e) { setError(errorText(e)); } finally { setBusy(null); }
  }

  if (reportId && existing.isLoading) return <Modal open onClose={onClose} title="Informe"><Spinner /></Modal>;
  if (!draft) return <Modal open onClose={onClose} title="Informe"><Alert>{errorText(existing.error)}</Alert></Modal>;
  const set = (k: string, v: string) => { setSaved(false); setDraft({ ...draft, content: { ...draft.content, [k]: v } }); };
  return (
    <Modal open wide onClose={onClose} title={id ? 'Informe (borrador)' : 'Nuevo informe'}
      footer={confirmSign ? <>
        <span className="mr-auto text-sm text-slate-700">Al firmar, el informe recibe folio y ya no se puede modificar ni borrar.</span>
        <Button variant="secondary" onClick={() => setConfirmSign(false)}>Volver</Button>
        <Button loading={busy === 'sign'} onClick={sign}><PenLine className="size-4" />Firmar definitivamente</Button>
      </> : <>
        {id && <Button variant="ghost" className="mr-auto text-red-700" loading={busy === 'delete'} onClick={remove}><Trash2 className="size-4" />Descartar borrador</Button>}
        {saved && <span className="text-sm text-emerald-700">Guardado</span>}
        <Button variant="secondary" loading={busy === 'save'} onClick={save}>Guardar borrador</Button>
        <Button onClick={() => setConfirmSign(true)}><PenLine className="size-4" />Firmar…</Button>
      </>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Título"><Input value={draft.title} maxLength={160} onChange={(e) => { setSaved(false); setDraft({ ...draft, title: e.target.value }); }} /></Field>
      {results.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-medium text-slate-700">Pruebas que sustentan el informe</p>
          <div className="grid gap-1 sm:grid-cols-2">
            {results.map((r) => (
              <Checkbox key={r.id} label={`${r.nombre} · ${fmtDay(r.fecha)}${r.puntaje !== null ? ` · ${r.puntaje}` : ''}${r.severidad ? ` (${r.severidad})` : ''}`}
                checked={draft.resultIds.includes(r.id)}
                onChange={(v) => { setSaved(false); setDraft({ ...draft, resultIds: v ? [...draft.resultIds, r.id] : draft.resultIds.filter((x) => x !== r.id) }); }} />
            ))}
          </div>
        </div>
      )}
      {REPORT_FIELDS.map((f) => (
        <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} hint={f.hint}>
          <Textarea rows={f.rows ?? 3} value={draft.content[f.key] ?? ''} maxLength={20000} onChange={(e) => set(f.key, e.target.value)} />
        </Field>
      ))}
      <p className="text-xs text-slate-500">* Obligatorio para firmar. El informe se guarda cifrado; necesitas tu cédula profesional registrada para firmarlo.</p>
    </Modal>
  );
}
