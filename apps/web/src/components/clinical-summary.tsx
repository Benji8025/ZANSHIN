'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, ShieldAlert } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { DIAGNOSIS_STATUS, RISK, SUMMARY_FIELDS, fmtDateTime, fmtDay } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';

interface Diagnosis { id: string; code: string; description: string; status: string; is_primary: boolean;
  diagnosed_on: string; resolved_on: string | null; diagnosticado_por: string }
interface Clinical {
  acceso: 'EDICION' | 'SOLO_LECTURA';
  ficha: Record<string, string> | null;
  riesgo: string;
  riesgoActualizado: { en: string; por: string } | null;
  version: number;
  actualizado: { en: string; por: string } | null;
  diagnosticos: Diagnosis[];
}

/** Capa clínica compartida: la ve y edita todo el equipo tratante (D5); Recepción no. */
export function ClinicalSummary({ patientId }: { patientId: string }) {
  const qc = useQueryClient();
  const q = useQuery<Clinical>({ queryKey: ['clinical', patientId], queryFn: () => api(`/patients/${patientId}/clinical`) });
  const [editing, setEditing] = useState(false);
  const [dx, setDx] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['clinical', patientId] });

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const c = q.data;
  const canEdit = c.acceso === 'EDICION';
  const risk = RISK[c.riesgo];
  const filled = SUMMARY_FIELDS.filter((f) => c.ficha?.[f.key]?.trim());

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <Card title="Ficha clínica" actions={canEdit && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}><Pencil className="size-4" />Editar</Button>}>
          {!filled.length ? (
            <p className="text-sm text-slate-500">{canEdit ? 'Aún no hay ficha clínica. Usa «Editar» para capturar motivo de consulta, antecedentes y plan.' : 'Sin ficha clínica.'}</p>
          ) : (
            <dl className="space-y-3 text-sm">
              {filled.map((f) => (
                <div key={f.key}>
                  <dt className="font-medium text-slate-700">{f.label}</dt>
                  <dd className="whitespace-pre-wrap text-slate-900">{c.ficha![f.key]}</dd>
                </div>
              ))}
            </dl>
          )}
          {c.actualizado && <p className="mt-4 text-xs text-slate-500">Última actualización: {fmtDateTime(c.actualizado.en)} · {c.actualizado.por}</p>}
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="Riesgo">
          <div className="flex items-center gap-2">
            {c.riesgo !== 'SIN_RIESGO' && <ShieldAlert className={`size-5 ${c.riesgo === 'ALTO' ? 'text-red-600' : 'text-amber-600'}`} />}
            <Badge tone={risk.tone}>{risk.label}</Badge>
          </div>
          {c.riesgoActualizado && <p className="mt-2 text-xs text-slate-500">Valorado {fmtDateTime(c.riesgoActualizado.en)} · {c.riesgoActualizado.por}</p>}
        </Card>
        <Card title="Diagnósticos" actions={canEdit && <Button size="sm" variant="secondary" onClick={() => setDx(true)}><Plus className="size-4" />Agregar</Button>}>
          {!c.diagnosticos.length ? <p className="text-sm text-slate-500">Sin diagnósticos registrados.</p> : (
            <ul className="space-y-3">
              {c.diagnosticos.map((d) => <DiagnosisItem key={d.id} d={d} canEdit={canEdit} onDone={refresh} />)}
            </ul>
          )}
        </Card>
      </div>
      {editing && <SummaryModal data={c} patientId={patientId} onClose={() => setEditing(false)} onDone={refresh} />}
      {dx && <DiagnosisModal patientId={patientId} onClose={() => setDx(false)} onDone={refresh} />}
    </div>
  );
}

function DiagnosisItem({ d, canEdit, onDone }: { d: Diagnosis; canEdit: boolean; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const closed = d.status === 'RESUELTO' || d.status === 'DESCARTADO';
  async function change(status: string) {
    setError(null);
    try { await api(`/diagnoses/${d.id}`, { method: 'PATCH', body: { status } }); onDone(); } catch (e) { setError(errorText(e)); }
  }
  return (
    <li className={`text-sm ${closed ? 'opacity-60' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <p><span className="font-mono font-semibold">{d.code}</span> · {d.description}</p>
        {d.is_primary && <Badge tone="violet">Principal</Badge>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {!canEdit && <Badge tone={DIAGNOSIS_STATUS[d.status].tone}>{DIAGNOSIS_STATUS[d.status].label}</Badge>}
        {canEdit && (
          <Select aria-label={`Cambiar estado de ${d.code}`} className="w-36 py-1 text-xs" value={d.status} onChange={(e) => change(e.target.value)}>
            {Object.entries(DIAGNOSIS_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        )}
        <span>{fmtDay(d.diagnosed_on)} · {d.diagnosticado_por}</span>
      </div>
      {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
    </li>
  );
}

function SummaryModal({ data, patientId, onClose, onDone }: { data: Clinical; patientId: string; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(SUMMARY_FIELDS.map((f) => [f.key, data.ficha?.[f.key] ?? ''])));
  const [risk, setRisk] = useState(data.riesgo);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try {
      await api(`/patients/${patientId}/clinical`, { method: 'PUT', body: { data: draft, riskLevel: risk, version: data.version } });
      onDone(); onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Ficha clínica" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">La ve todo el equipo tratante y Dirección. Las notas detalladas de cada sesión van en «Notas».</p>
      <Field label="Nivel de riesgo">
        <Select value={risk} onChange={(e) => setRisk(e.target.value)} className="w-64">
          {Object.entries(RISK).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </Field>
      {SUMMARY_FIELDS.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint}>
          <Textarea value={draft[f.key]} maxLength={10000} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
        </Field>
      ))}
    </Modal>
  );
}

function DiagnosisModal({ patientId, onClose, onDone }: { patientId: string; onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState('ACTIVO');
  const [primary, setPrimary] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try {
      await api(`/patients/${patientId}/diagnoses`, { method: 'POST', body: { code, description, status, isPrimary: primary } });
      onDone(); onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Agregar diagnóstico"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Agregar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Código CIE" hint="Ej. F32.1 o 6A70"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></Field>
        <Field label="Descripción" className="sm:col-span-2"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      </div>
      <Field label="Estado">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          {Object.entries(DIAGNOSIS_STATUS).filter(([k]) => k !== 'RESUELTO' && k !== 'DESCARTADO').map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
      </Field>
      <Checkbox label="Diagnóstico principal" checked={primary} onChange={setPrimary} />
    </Modal>
  );
}
