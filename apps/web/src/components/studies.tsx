'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, FileText, FlaskConical, Paperclip, Upload } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { STUDY_KIND, STUDY_STATUS, fmtDateTime, fmtDay, localDate } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';
import { CancelModal } from '@/components/medication';

interface StudyFile { id: string; filename: string; mime_type: string; size_bytes: number; created_at: string; subido_por: string }
interface Study {
  id: string; folio: string; tipo: string; nombre: string; indicacion: string | null; ayuno: boolean; status: string;
  solicitado: { en: string; por: string };
  resultado: { fecha: string; registrado: string; por: string; resumen: string | null } | null;
  cancelado: { en: string; motivo: string } | null;
  puedeCancelar: boolean; archivos: StudyFile[];
}
interface StudiesData { puedeSolicitar: boolean; puedeRegistrarResultado: boolean; estudios: Study[] }

export const MAX_MB = 10;
export const ACCEPT = 'application/pdf,image/jpeg,image/png';
export const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('No se pudo leer el archivo'));
    r.readAsDataURL(file);
  });
}

async function uploadFile(studyId: string, file: File) {
  if (!ACCEPT.split(',').includes(file.type)) throw new Error('Solo se aceptan PDF, JPG o PNG');
  if (file.size > MAX_MB * 1024 * 1024) throw new Error(`El archivo pesa más de ${MAX_MB} MB`);
  await api(`/studies/${studyId}/files`, { method: 'POST', body: { filename: file.name, mimeType: file.type, dataBase64: await toBase64(file) } });
}

/** Estudios médicos: los solicita psiquiatría; los ve y registra resultados todo el equipo tratante (D5). */
export function StudiesSection({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const q = useQuery<StudiesData>({ queryKey: ['studies', patientId], queryFn: () => api(`/patients/${patientId}/studies`) });
  const [modal, setModal] = useState<null | 'order' | { result: Study } | { cancel: Study }>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['studies', patientId] });

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const d = q.data;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-600">Solicitudes de laboratorio y gabinete, con sus resultados. Las ve todo el equipo tratante.</p>
        {d.puedeSolicitar && <Button onClick={() => setModal('order')}><FlaskConical className="size-4" />Solicitar estudio</Button>}
      </div>
      {!d.estudios.length ? <Empty>No hay estudios solicitados.</Empty> : d.estudios.map((s) => (
        <StudyCard key={s.id} s={s} canResult={d.puedeRegistrarResultado} onResult={() => setModal({ result: s })}
          onCancel={() => setModal({ cancel: s })} onChanged={refresh} />
      ))}
      {modal === 'order' && <OrderModal patientId={patientId} onClose={() => setModal(null)}
        onDone={(r) => { refresh(); window.open(`/api/studies/${r.id}/pdf`, '_blank', 'noopener'); }} />}
      {modal && typeof modal === 'object' && 'result' in modal && <ResultModal study={modal.result} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'cancel' in modal && <CancelModal title={`Cancelar estudio ${modal.cancel.folio}`}
        hint="La solicitud conserva su folio y queda marcada como cancelada." url={`/studies/${modal.cancel.id}/cancel`}
        onClose={() => setModal(null)} onDone={refresh} />}
    </div>
  );
}

function StudyCard({ s, canResult, onResult, onCancel, onChanged }:
  { s: Study; canResult: boolean; onResult: () => void; onCancel: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const st = STUDY_STATUS[s.status];
  async function attach(file?: File) {
    if (!file) return;
    setBusy(true); setError(null);
    try { await uploadFile(s.id, file); onChanged(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2"><span className="font-mono">{s.folio}</span>
      <Badge tone="blue">{STUDY_KIND[s.tipo]}</Badge><Badge tone={st.tone}>{st.label}</Badge></span>}
      actions={<>
        <Button size="sm" variant="secondary" onClick={() => window.open(`/api/studies/${s.id}/pdf`, '_blank', 'noopener')}><FileText className="size-4" />Solicitud</Button>
        {canResult && s.status === 'SOLICITADO' && <Button size="sm" onClick={onResult}>Registrar resultado</Button>}
        {s.puedeCancelar && <Button size="sm" variant="ghost" onClick={onCancel}><Ban className="size-4" />Cancelar</Button>}
      </>}>
      <p className="font-medium text-slate-900">{s.nombre}</p>
      <p className="mt-0.5 text-xs text-slate-500">Solicitado {fmtDateTime(s.solicitado.en)} · {s.solicitado.por}{s.ayuno ? ' · Requiere ayuno' : ''}</p>
      {s.indicacion && <p className="mt-2 text-sm text-slate-700"><span className="font-medium">Justificación: </span>{s.indicacion}</p>}
      {s.cancelado && <p className="mt-2 text-sm text-red-700">Cancelado {fmtDateTime(s.cancelado.en)}: {s.cancelado.motivo}</p>}
      {s.resultado && (
        <div className="mt-3 rounded-md bg-slate-50 p-3 text-sm">
          <p className="text-xs text-slate-500">Resultado del {fmtDay(s.resultado.fecha)} · registrado por {s.resultado.por}</p>
          {s.resultado.resumen && <p className="mt-1 whitespace-pre-wrap text-slate-900">{s.resultado.resumen}</p>}
        </div>
      )}
      {(s.archivos.length > 0 || (canResult && s.status !== 'CANCELADO')) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {s.archivos.map((f) => (
            <a key={f.id} href={`/api/study-files/${f.id}`} target="_blank" rel="noopener"
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
              title={`Subido ${fmtDateTime(f.created_at)} por ${f.subido_por}`}>
              <Paperclip className="size-3.5" />{f.filename} <span className="text-slate-400">({kb(f.size_bytes)})</span>
            </a>
          ))}
          {canResult && s.status !== 'CANCELADO' && (
            <label className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-teal-800 hover:bg-teal-50">
              <Upload className="size-3.5" />{busy ? 'Subiendo…' : 'Adjuntar archivo'}
              <input type="file" accept={ACCEPT} className="sr-only" disabled={busy}
                onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
    </Card>
  );
}

function OrderModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: (r: { id: string; folio: string }) => void }) {
  const [kind, setKind] = useState('LABORATORIO');
  const [name, setName] = useState('');
  const [indication, setIndication] = useState('');
  const [fasting, setFasting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try {
      onDone(await api(`/patients/${patientId}/studies`, { method: 'POST', body: { kind, name, indication: indication || undefined, fasting } }));
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Solicitar estudio"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Solicitar e imprimir</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Field label="Tipo">
        <Select value={kind} onChange={(e) => setKind(e.target.value)} className="w-56">
          {Object.entries(STUDY_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Field>
      <Field label="Estudio(s)" hint="Puedes listar varios en una sola solicitud, separados por coma.">
        <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Biometría hemática, química sanguínea, perfil tiroideo" />
      </Field>
      <Field label="Justificación clínica (se imprime)"><Textarea value={indication} maxLength={1000} onChange={(e) => setIndication(e.target.value)} /></Field>
      <Checkbox label="Requiere ayuno" checked={fasting} onChange={setFasting} />
    </Modal>
  );
}

function ResultModal({ study, onClose, onDone }: { study: Study; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(localDate());
  const [summary, setSummary] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try {
      await api(`/studies/${study.id}/result`, { method: 'POST', body: { resultDate: date, summary } });
      onDone();
      if (file) {
        try { await uploadFile(study.id, file); onDone(); }
        catch (e) { setError(`El resultado se guardó, pero el archivo no: ${errorText(e)}. Puedes adjuntarlo desde la tarjeta del estudio.`); return; }
      }
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={`Resultado de ${study.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">{study.nombre}</p>
      <Field label="Fecha del resultado"><Input type="date" className="w-48" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label="Interpretación o resumen" hint="Se guarda cifrado. Lo ve todo el equipo tratante.">
        <Textarea value={summary} maxLength={4000} onChange={(e) => setSummary(e.target.value)} />
      </Field>
      <Field label={`Archivo (PDF, JPG o PNG, máx. ${MAX_MB} MB, opcional)`}>
        <input type="file" accept={ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block text-sm text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-slate-200" />
      </Field>
    </Modal>
  );
}
