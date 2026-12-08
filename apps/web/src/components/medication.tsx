'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, FileText, Pill, Plus, Trash2 } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe } from '@/lib/session';
import { CONTROLLED, MED_STATUS, RX_STATUS, fmtDateTime, fmtDay } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Table, Textarea } from '@/components/ui';

interface Medication {
  id: string; generic_name: string; brand_name: string | null; presentation: string | null; dose: string | null; route: string | null;
  frequency: string | null; controlled: string; source: 'RECETA' | 'EXTERNO'; receta_folio: string | null; receta_status: string | null; external_prescriber: string | null;
  started_on: string; ended_on: string | null; status: string; status_reason: string | null; recetado_por: string | null;
}
interface Rx {
  id: string; folio: string; status: string; emitida: string; medico: string; medicoId: string; controlada: boolean;
  diagnostico: string | null; medicamentos: string[]; cancelada: { en: string; motivo: string; por: string } | null;
}

const openPdf = (url: string) => window.open(`/api${url}`, '_blank', 'noopener');

/**
 * Medicamentos activos (todo el equipo tratante, D5) y recetas (psiquiatría y Dirección).
 */
export function MedicationSection({ patientId }: { patientId: string }) {
  const can = useCan();
  const me = useMe();
  const qc = useQueryClient();
  const meds = useQuery<{ puedeEditar: boolean; medicamentos: Medication[] }>({
    queryKey: ['medications', patientId], queryFn: () => api(`/patients/${patientId}/medications`) });
  const rx = useQuery<{ puedeEmitir: boolean; recetas: Rx[] }>({
    queryKey: ['prescriptions', patientId], queryFn: () => api(`/patients/${patientId}/prescriptions`), enabled: can('prescriptions:read') });
  const [modal, setModal] = useState<null | 'rx' | 'external' | { end: Medication } | { cancel: Rx }>(null);
  const [notice, setNotice] = useState<{ tone: 'green' | 'amber'; text: string } | null>(null);
  const [showPast, setShowPast] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['medications', patientId] }); qc.invalidateQueries({ queryKey: ['prescriptions', patientId] }); };

  if (meds.isLoading) return <Spinner />;
  if (meds.error || !meds.data) return <Alert>{errorText(meds.error)}</Alert>;
  const active = meds.data.medicamentos.filter((m) => m.status === 'ACTIVO');
  const past = meds.data.medicamentos.filter((m) => m.status !== 'ACTIVO');
  const canEdit = meds.data.puedeEditar;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <Card title="Medicamentos activos" actions={canEdit && (
        <Button size="sm" variant="secondary" onClick={() => setModal('external')}><Plus className="size-4" />Registrar medicamento externo</Button>)}>
        {!active.length ? <p className="text-sm text-slate-500">Sin medicamentos activos registrados.</p> : (
          <MedTable meds={active} onEnd={canEdit ? (m) => setModal({ end: m }) : undefined} />
        )}
        {past.length > 0 && (
          <div className="mt-4">
            <button className="text-sm font-medium text-teal-800 hover:underline" onClick={() => setShowPast(!showPast)}>
              {showPast ? 'Ocultar' : 'Ver'} historial ({past.length})
            </button>
            {showPast && <div className="mt-2"><MedTable meds={past} /></div>}
          </div>
        )}
        {!can('prescriptions:read') && <p className="mt-3 text-xs text-slate-500">Las recetas completas solo las consultan psiquiatría y Dirección.</p>}
      </Card>

      {can('prescriptions:read') && (
        <Card title="Recetas" actions={rx.data?.puedeEmitir && <Button size="sm" onClick={() => setModal('rx')}><Pill className="size-4" />Nueva receta</Button>}>
          {rx.isLoading ? <Spinner /> : rx.error ? <Alert>{errorText(rx.error)}</Alert> : !rx.data!.recetas.length ? (
            <Empty>{rx.data!.puedeEmitir ? 'Aún no hay recetas. Usa «Nueva receta»; los medicamentos pasan solos a la lista de activos.' : 'Sin recetas.'}</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {rx.data!.recetas.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                  <div className="min-w-0 text-sm">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold">{r.folio}</span>
                      <Badge tone={RX_STATUS[r.status].tone}>{RX_STATUS[r.status].label}</Badge>
                      {r.controlada && <Badge tone="red">Psicotrópico</Badge>}
                    </p>
                    <p className="mt-0.5 text-slate-500">{fmtDateTime(r.emitida)} · {r.medico}{r.diagnostico ? ` · ${r.diagnostico}` : ''}</p>
                    <ul className="mt-1 list-inside list-disc text-slate-800">{r.medicamentos.map((m, i) => <li key={i}>{m}</li>)}</ul>
                    {r.cancelada && <p className="mt-1 text-xs text-red-700">Cancelada {fmtDateTime(r.cancelada.en)} por {r.cancelada.por}: {r.cancelada.motivo}</p>}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => openPdf(`/prescriptions/${r.id}/pdf`)}><FileText className="size-4" />PDF</Button>
                    {r.status === 'EMITIDA' && (r.medicoId === me.id || me.roles.includes('DIRECCION')) && (
                      <Button size="sm" variant="ghost" onClick={() => setModal({ cancel: r })}><Ban className="size-4" />Cancelar</Button>)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {modal === 'rx' && <PrescriptionModal patientId={patientId} onClose={() => setModal(null)}
        onDone={(r) => { refresh(); setNotice({ tone: 'green', text: `Receta ${r.folio} emitida.` }); openPdf(`/prescriptions/${r.id}/pdf`); }} />}
      {modal === 'external' && <ExternalMedModal patientId={patientId} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'end' in modal && <EndMedModal med={modal.end} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && typeof modal === 'object' && 'cancel' in modal && <CancelModal title={`Cancelar receta ${modal.cancel.folio}`}
        hint="La receta conserva su folio y queda marcada como cancelada, también en la verificación por QR."
        url={`/prescriptions/${modal.cancel.id}/cancel`} onClose={() => setModal(null)}
        onDone={(r: { medicamentosPorRevisar: number }) => { refresh();
          setNotice(r.medicamentosPorRevisar
            ? { tone: 'amber', text: `Receta cancelada. ${r.medicamentosPorRevisar === 1 ? 'Queda 1 medicamento activo' : `Quedan ${r.medicamentosPorRevisar} medicamentos activos`} de esa receta: se avisó al psiquiatra para que los revise.` }
            : { tone: 'green', text: 'Receta cancelada. Sus medicamentos se suspendieron.' }); }} />}
    </div>
  );
}

function MedTable({ meds, onEnd }: { meds: Medication[]; onEnd?: (m: Medication) => void }) {
  return (
    <Table head={['Medicamento', 'Indicación', 'Origen', 'Periodo', ...(onEnd ? [''] : [])]}>
      {meds.map((m) => (
        <tr key={m.id} className="align-top">
          <td className="px-3 py-2">
            <p className="font-medium text-slate-900">{m.generic_name}{m.brand_name ? ` (${m.brand_name})` : ''}</p>
            {m.presentation && <p className="text-xs text-slate-500">{m.presentation}</p>}
            {m.controlled !== 'NO' && <Badge tone="red">{CONTROLLED[m.controlled].short}</Badge>}
          </td>
          <td className="px-3 py-2 text-slate-700">{[m.dose, m.route && `vía ${m.route.toLowerCase()}`, m.frequency].filter(Boolean).join(', ') || '—'}</td>
          <td className="px-3 py-2 text-xs text-slate-600">
            {m.source === 'RECETA' ? <>Receta {m.receta_folio ?? ''}<br />{m.recetado_por}</> : <>Externo{m.external_prescriber ? <><br />{m.external_prescriber}</> : null}</>}
            {m.status === 'ACTIVO' && m.receta_status === 'CANCELADA' && <div className="mt-1"><Badge tone="amber">Receta cancelada: revisar</Badge></div>}
          </td>
          <td className="px-3 py-2 text-xs text-slate-600">
            Desde {fmtDay(m.started_on)}
            {m.ended_on && <><br />Hasta {fmtDay(m.ended_on)} <Badge tone={MED_STATUS[m.status].tone}>{MED_STATUS[m.status].label}</Badge></>}
            {m.status_reason && <p className="mt-0.5 text-slate-500">{m.status_reason}</p>}
          </td>
          {onEnd && <td className="px-3 py-2 text-right"><Button size="sm" variant="ghost" onClick={() => onEnd(m)}>Suspender</Button></td>}
        </tr>
      ))}
    </Table>
  );
}

interface ItemDraft { genericName: string; brandName: string; presentation: string; dose: string; route: string; frequency: string;
  duration: string; quantity: string; instructions: string; controlled: string; addToActive: boolean }
const emptyItem = (): ItemDraft => ({ genericName: '', brandName: '', presentation: '', dose: '', route: 'Oral', frequency: '', duration: '',
  quantity: '', instructions: '', controlled: 'NO', addToActive: true });

function PrescriptionModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: (r: { id: string; folio: string }) => void }) {
  const clinical = useQuery<{ ficha: Record<string, string> | null; diagnosticos: { code: string; description: string; is_primary: boolean; status: string }[] }>({
    queryKey: ['clinical', patientId], queryFn: () => api(`/patients/${patientId}/clinical`) });
  const primary = clinical.data?.diagnosticos.find((d) => d.is_primary && d.status !== 'RESUELTO' && d.status !== 'DESCARTADO');
  const [items, setItems] = useState<ItemDraft[]>([emptyItem()]);
  const [extra, setExtra] = useState({ diagnosis: '', weightKg: '', heightCm: '', bloodPressure: '', allergies: '', generalInstructions: '' });
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Diagnóstico principal y alergias de la ficha como sugerencia inicial
  const ex = touched ? extra : { ...extra, diagnosis: extra.diagnosis || (primary ? `${primary.code} ${primary.description}` : ''),
    allergies: extra.allergies || (clinical.data?.ficha?.alergias ?? '') };
  const setEx = (k: keyof typeof extra, v: string) => { setTouched(true); setExtra({ ...ex, [k]: v }); };
  const setItem = (i: number, k: keyof ItemDraft, v: string | boolean) => setItems(items.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  const num = (v: string) => (v.trim() ? Number(v.replace(',', '.')) : undefined);

  async function save() {
    setBusy(true); setError(null);
    try {
      const r = await api<{ id: string; folio: string }>(`/patients/${patientId}/prescriptions`, { method: 'POST', body: {
        items: items.map((it) => ({ ...it, brandName: it.brandName || undefined, instructions: it.instructions || undefined })),
        diagnosis: ex.diagnosis || undefined, weightKg: num(ex.weightKg), heightCm: num(ex.heightCm),
        bloodPressure: ex.bloodPressure || undefined, allergies: ex.allergies || undefined, generalInstructions: ex.generalInstructions || undefined } });
      onDone(r); onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open onClose={onClose} title="Nueva receta" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Emitir e imprimir</Button></>}>
      {error && <Alert>{error}</Alert>}
      <Alert tone="amber">Al emitirla recibe folio y ya no se puede modificar; si hay un error, se cancela y se emite otra.</Alert>
      {items.map((it, i) => (
        <fieldset key={i} className="space-y-3 rounded-md border border-slate-200 p-3">
          <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-slate-700">
            Medicamento {i + 1}
            {items.length > 1 && <button type="button" onClick={() => setItems(items.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600" aria-label={`Quitar medicamento ${i + 1}`}><Trash2 className="size-4" /></button>}
          </legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nombre genérico"><Input value={it.genericName} onChange={(e) => setItem(i, 'genericName', e.target.value)} placeholder="Sertralina" /></Field>
            <Field label="Nombre comercial (opcional)"><Input value={it.brandName} onChange={(e) => setItem(i, 'brandName', e.target.value)} /></Field>
            <Field label="Presentación"><Input value={it.presentation} onChange={(e) => setItem(i, 'presentation', e.target.value)} placeholder="Tabletas de 50 mg" /></Field>
            <Field label="Dosis"><Input value={it.dose} onChange={(e) => setItem(i, 'dose', e.target.value)} placeholder="1 tableta" /></Field>
            <Field label="Vía"><Input value={it.route} onChange={(e) => setItem(i, 'route', e.target.value)} /></Field>
            <Field label="Frecuencia"><Input value={it.frequency} onChange={(e) => setItem(i, 'frequency', e.target.value)} placeholder="cada 24 horas por la mañana" /></Field>
            <Field label="Duración"><Input value={it.duration} onChange={(e) => setItem(i, 'duration', e.target.value)} placeholder="30 días" /></Field>
            <Field label="Cantidad a surtir"><Input value={it.quantity} onChange={(e) => setItem(i, 'quantity', e.target.value)} placeholder="1 caja con 30 tabletas" /></Field>
          </div>
          <Field label="Indicaciones de este medicamento (opcional)"><Input value={it.instructions} onChange={(e) => setItem(i, 'instructions', e.target.value)} /></Field>
          <div className="flex flex-wrap items-center gap-4">
            <Select aria-label="Clasificación" value={it.controlled} onChange={(e) => setItem(i, 'controlled', e.target.value)} className="w-auto">
              {Object.entries(CONTROLLED).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
            <Checkbox label="Agregar a medicamentos activos" checked={it.addToActive} onChange={(v) => setItem(i, 'addToActive', v)} />
          </div>
        </fieldset>
      ))}
      {items.length < 8 && <Button variant="secondary" size="sm" onClick={() => setItems([...items, emptyItem()])}><Plus className="size-4" />Otro medicamento</Button>}
      <p className="text-xs text-slate-500">Los estupefacientes (grupo I) no se emiten aquí: requieren el recetario especial de COFEPRIS.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Peso (kg)"><Input inputMode="decimal" value={ex.weightKg} onChange={(e) => setEx('weightKg', e.target.value)} /></Field>
        <Field label="Talla (cm)"><Input inputMode="decimal" value={ex.heightCm} onChange={(e) => setEx('heightCm', e.target.value)} /></Field>
        <Field label="Tensión arterial"><Input value={ex.bloodPressure} onChange={(e) => setEx('bloodPressure', e.target.value)} placeholder="120/80" /></Field>
      </div>
      <Field label="Diagnóstico (se imprime)"><Input value={ex.diagnosis} onChange={(e) => setEx('diagnosis', e.target.value)} /></Field>
      <Field label="Alergias" hint="Vacío se imprime como «Negadas»."><Input value={ex.allergies} onChange={(e) => setEx('allergies', e.target.value)} /></Field>
      <Field label="Indicaciones generales"><Textarea value={ex.generalInstructions} onChange={(e) => setEx('generalInstructions', e.target.value)} /></Field>
    </Modal>
  );
}

function ExternalMedModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ genericName: '', brandName: '', presentation: '', dose: '', route: '', frequency: '', controlled: 'NO', externalPrescriber: '', startedOn: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  async function save() {
    setBusy(true); setError(null);
    try {
      await api(`/patients/${patientId}/medications`, { method: 'POST',
        body: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '')) });
      onDone(); onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Medicamento indicado fuera de la clínica"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Registrar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre genérico"><Input value={f.genericName} onChange={(e) => set('genericName', e.target.value)} /></Field>
        <Field label="Nombre comercial"><Input value={f.brandName} onChange={(e) => set('brandName', e.target.value)} /></Field>
        <Field label="Presentación"><Input value={f.presentation} onChange={(e) => set('presentation', e.target.value)} /></Field>
        <Field label="Dosis"><Input value={f.dose} onChange={(e) => set('dose', e.target.value)} /></Field>
        <Field label="Vía"><Input value={f.route} onChange={(e) => set('route', e.target.value)} /></Field>
        <Field label="Frecuencia"><Input value={f.frequency} onChange={(e) => set('frequency', e.target.value)} /></Field>
        <Field label="Indicado por"><Input value={f.externalPrescriber} onChange={(e) => set('externalPrescriber', e.target.value)} placeholder="Médico o institución" /></Field>
        <Field label="Desde"><Input type="date" value={f.startedOn} onChange={(e) => set('startedOn', e.target.value)} /></Field>
      </div>
      <Select aria-label="Clasificación" value={f.controlled} onChange={(e) => set('controlled', e.target.value)}>
        {Object.entries(CONTROLLED).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </Select>
    </Modal>
  );
}

function EndMedModal({ med, onClose, onDone }: { med: Medication; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState('SUSPENDIDO');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try { await api(`/medications/${med.id}/end`, { method: 'POST', body: { status, reason: reason || undefined } }); onDone(); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={`Suspender ${med.generic_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Para cambiar la dosis, suspende este registro y emite una receta nueva (o registra el nuevo esquema).</p>
      <Field label="Motivo del cambio">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="SUSPENDIDO">Suspendido (efectos adversos, decisión clínica…)</option>
          <option value="TERMINADO">Terminado (concluyó el tratamiento)</option>
        </Select>
      </Field>
      <Field label="Detalle (opcional)"><Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

/** Cancelación con motivo (recetas y estudios). */
export function CancelModal<T>({ title, hint, url, onClose, onDone }: { title: string; hint: string; url: string; onClose: () => void; onDone: (r: T) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try { onDone(await api<T>(url, { method: 'POST', body: { reason } })); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={title}
      footer={<><Button variant="secondary" onClick={onClose}>Volver</Button><Button variant="danger" loading={busy} onClick={save}>Cancelar definitivamente</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">{hint}</p>
      <Field label="Motivo"><Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}
