'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, FilePlus2, Lock, Share2, ShieldCheck, ShieldX, UserPlus } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useMe } from '@/lib/session';
import { NOTE_KIND_ROLE, NOTE_KINDS, noteFields, type NoteKind } from '@clinica/permissions';
import { NOTE_KIND, fmtDateTime, fmtDay, localDate } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';

type Content = Record<string, string>;
interface NoteItem { id: string; session_date: string; kind: string; status: 'BORRADOR' | 'FIRMADA'; signed_at: string | null;
  author_id: string; autor: string; adendas: number; acceso: 'AUTOR' | 'DIRECCION' | 'CONCESION' }
interface NoteDetail {
  id: string; autor: string; autorId: string; fechaSesion: string; tipo: string; status: 'BORRADOR' | 'FIRMADA'; firmadaEn: string | null;
  huella: string | null; integra: boolean; acceso: string; editable: boolean; contenido: Content;
  adendas: { id: string; autor: string; creada: string; texto: string; integra: boolean }[];
}
export interface TeamMember { profesionalId: string; profesional: string; disciplina: string }

const emptyContent = (kind: string): Content => Object.fromEntries(noteFields(kind).map((f) => [f.key, '']));
const INTAKE: Record<string, NoteKind> = { PSICOLOGIA: 'ENTREVISTA_PSICOLOGICA', PSIQUIATRIA: 'ENTREVISTA_PSIQUIATRICA' };
/** Tipos que el usuario puede redactar: las entrevistas, solo su disciplina. */
const kindsFor = (roles: string[]) => NOTE_KINDS.filter((k) => !NOTE_KIND_ROLE[k] || roles.includes(NOTE_KIND_ROLE[k]!));
const ACCESS_LABEL: Record<string, string> = { AUTOR: 'Tuya', DIRECCION: 'Acceso de Dirección', CONCESION: 'Compartida contigo' };

/**
 * Notas detalladas de sesión: privadas del autor (y Dirección, firmadas).
 * Otro profesional del equipo solo las ve si el autor las comparte y Dirección lo aprueba (D4).
 */
export function ClinicalNotes({ patientId, team }: { patientId: string; team: TeamMember[] }) {
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery<{ puedeEscribir: boolean; notas: NoteItem[] }>({ queryKey: ['notes', patientId], queryFn: () => api(`/patients/${patientId}/notes`) });
  const [open, setOpen] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'new' | 'intake' | 'request' | 'share'>(null);
  const intakeKind = me.roles.map((r) => INTAKE[r]).find(Boolean);
  const refresh = () => qc.invalidateQueries({ queryKey: ['notes', patientId] });

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const { puedeEscribir, notas } = q.data;
  const colleagues = team.filter((t) => t.profesionalId !== me.id);
  const mySigned = notas.filter((n) => n.author_id === me.id && n.status === 'FIRMADA');

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-sm text-slate-600"><Lock className="size-4" />
          Las notas detalladas solo las ven su autor y Dirección, salvo que se compartan con aprobación.</p>
        <div className="flex flex-wrap gap-2">
          {puedeEscribir && colleagues.length > 0 && <Button variant="secondary" size="sm" onClick={() => setModal('request')}><UserPlus className="size-4" />Solicitar notas</Button>}
          {puedeEscribir && colleagues.length > 0 && mySigned.length > 0 && <Button variant="secondary" size="sm" onClick={() => setModal('share')}><Share2 className="size-4" />Compartir mis notas</Button>}
          {puedeEscribir && intakeKind && <Button variant="secondary" size="sm" onClick={() => setModal('intake')}><ClipboardList className="size-4" />Entrevista inicial</Button>}
          {puedeEscribir && <Button size="sm" onClick={() => setModal('new')}><FilePlus2 className="size-4" />Nueva nota</Button>}
        </div>
      </div>
      {!notas.length ? <Empty>{puedeEscribir ? 'Aún no hay notas. Usa «Nueva nota» al terminar cada sesión.' : 'No hay notas que puedas consultar.'}</Empty> : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {notas.map((n) => (
              <li key={n.id}>
                <button onClick={() => setOpen(n.id)} className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left hover:bg-slate-50">
                  <span className="text-sm">
                    <span className="font-medium">{fmtDay(n.session_date)}</span> · {NOTE_KIND[n.kind]} · {n.autor}
                    {n.adendas > 0 && <span className="text-slate-500"> · {n.adendas} adenda{n.adendas > 1 ? 's' : ''}</span>}
                  </span>
                  <span className="flex gap-1.5">
                    {n.acceso !== 'AUTOR' && <Badge tone="violet">{ACCESS_LABEL[n.acceso]}</Badge>}
                    {n.status === 'BORRADOR' ? <Badge tone="amber">Borrador</Badge> : <Badge tone="green">Firmada</Badge>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {open && <NoteModal id={open} canAmend={puedeEscribir} onClose={() => setOpen(null)} onChanged={refresh} />}
      {(modal === 'new' || modal === 'intake') && <NoteEditor patientId={patientId} initialKind={modal === 'intake' ? intakeKind : undefined} onClose={() => setModal(null)} onSaved={(id) => { refresh(); setModal(null); setOpen(id); }} />}
      {modal === 'request' && <RequestModal patientId={patientId} colleagues={colleagues} onClose={() => setModal(null)} />}
      {modal === 'share' && <ShareModal patientId={patientId} colleagues={colleagues} notes={mySigned} onClose={() => setModal(null)} />}
    </>
  );
}

function NoteEditor({ patientId, note, initialKind, onClose, onSaved }:
  { patientId: string; note?: NoteDetail; initialKind?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const me = useMe();
  const [date, setDate] = useState(note?.fechaSesion ?? localDate());
  const [kind, setKindState] = useState(note?.tipo ?? initialKind ?? 'SEGUIMIENTO');
  const [content, setContent] = useState<Content>(note?.contenido ?? emptyContent(note?.tipo ?? initialKind ?? 'SEGUIMIENTO'));
  const fields = noteFields(kind);
  const intake = kind.startsWith('ENTREVISTA_');
  /** Al cambiar a otra plantilla se conserva lo escrito en los campos que existan en ambas. */
  function setKind(k: string) {
    const next = emptyContent(k);
    for (const key of Object.keys(next)) next[key] = content[key] ?? '';
    const lost = Object.entries(content).filter(([key, v]) => v.trim() && !(key in next));
    if (lost.length && !window.confirm('La otra plantilla tiene campos distintos: se perderá lo escrito en algunos campos. ¿Continuar?')) return;
    setKindState(k); setContent(next);
  }
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try {
      if (note) {
        await api(`/notes/${note.id}`, { method: 'PATCH', body: { sessionDate: date, kind, content } });
        onSaved(note.id);
      } else {
        const r = await api<{ id: string }>(`/patients/${patientId}/notes`, { method: 'POST', body: { sessionDate: date, kind, content } });
        onSaved(r.id);
      }
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={note ? 'Editar borrador' : intake ? NOTE_KIND[kind] : 'Nueva nota de sesión'} wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Guardar borrador</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={intake ? 'Fecha de la entrevista' : 'Fecha de la sesión'}><Input type="date" value={date} max={localDate()} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Tipo de nota">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {kindsFor(me.roles).map((k) => <option key={k} value={k}>{NOTE_KIND[k]}</option>)}
          </Select>
        </Field>
      </div>
      {intake && <p className="text-sm text-slate-600">Llena lo que obtengas en la entrevista; puedes guardar el borrador y completarlo después. Ningún campo es obligatorio.</p>}
      {fields.map((f) => (
        <Field key={f.key} label={f.label} hint={f.hint}>
          <Textarea rows={f.rows ?? 3} value={content[f.key] ?? ''} maxLength={10000} onChange={(e) => setContent({ ...content, [f.key]: e.target.value })} />
        </Field>
      ))}
      <p className="text-xs text-slate-500">Se guarda como borrador: solo tú lo ves y puedes editarlo. Al firmarla ya no se podrá modificar.</p>
    </Modal>
  );
}

function NoteModal({ id, canAmend, onClose, onChanged }: { id: string; canAmend: boolean; onClose: () => void; onChanged: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const q = useQuery<NoteDetail>({ queryKey: ['note', id], queryFn: () => api(`/notes/${id}`) });
  const [mode, setMode] = useState<null | 'edit' | 'sign' | 'addendum' | 'delete'>(null);
  const [addendum, setAddendum] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => { qc.invalidateQueries({ queryKey: ['note', id] }); onChanged(); };

  async function act(fn: () => Promise<unknown>, close = false) {
    setBusy(true); setError(null);
    try { await fn(); setMode(null); setAddendum(''); if (close) { onChanged(); onClose(); } else reload(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  const n = q.data;
  if (mode === 'edit' && n) return <NoteEditor patientId="" note={n} onClose={() => setMode(null)} onSaved={() => { setMode(null); reload(); }} />;
  const mine = n?.autorId === me.id;

  return (
    <Modal open onClose={onClose} title={n?.tipo.startsWith('ENTREVISTA_') ? NOTE_KIND[n.tipo] : 'Nota de sesión'} wide footer={n && (
      mode === 'sign' ? <>
        <Button variant="secondary" onClick={() => setMode(null)}>Volver</Button>
        <Button loading={busy} onClick={() => act(() => api(`/notes/${id}/sign`, { method: 'POST' }))}>Firmar definitivamente</Button>
      </> : mode === 'delete' ? <>
        <Button variant="secondary" onClick={() => setMode(null)}>Volver</Button>
        <Button variant="danger" loading={busy} onClick={() => act(() => api(`/notes/${id}`, { method: 'DELETE' }), true)}>Descartar borrador</Button>
      </> : mode === 'addendum' ? <>
        <Button variant="secondary" onClick={() => setMode(null)}>Cancelar</Button>
        <Button loading={busy} disabled={addendum.trim().length < 5}
          onClick={() => act(() => api(`/notes/${id}/addenda`, { method: 'POST', body: { text: addendum } }))}>Agregar adenda</Button>
      </> : n.editable ? <>
        <Button variant="ghost" onClick={() => setMode('delete')}>Descartar</Button>
        <Button variant="secondary" onClick={() => setMode('edit')}>Editar</Button>
        <Button onClick={() => setMode('sign')}>Firmar</Button>
      </> : mine && n.status === 'FIRMADA' && canAmend ? <Button variant="secondary" onClick={() => setMode('addendum')}>Agregar adenda</Button>
        : <Button variant="secondary" onClick={onClose}>Cerrar</Button>
    )}>
      {q.isLoading ? <Spinner /> : !n ? <Alert>{errorText(q.error)}</Alert> : <>
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{fmtDay(n.fechaSesion)} · {NOTE_KIND[n.tipo]} · {n.autor}</span>
          {n.status === 'BORRADOR' ? <Badge tone="amber">Borrador</Badge> : <Badge tone="green">Firmada {fmtDateTime(n.firmadaEn!)}</Badge>}
          {n.acceso !== 'AUTOR' && <Badge tone="violet">{ACCESS_LABEL[n.acceso]}</Badge>}
        </div>
        {n.status === 'FIRMADA' && (n.integra
          ? <p className="flex items-center gap-1 text-xs text-emerald-700"><ShieldCheck className="size-3.5" />Firma íntegra · huella {n.huella!.slice(0, 16)}…</p>
          : <Alert><ShieldX className="mr-1 inline size-4" />La nota no coincide con su firma: pudo haber sido alterada. Avisa a Dirección.</Alert>)}
        {mode === 'sign' && <Alert tone="amber">Al firmar, la nota queda cerrada: no se podrá modificar ni borrar. Las correcciones posteriores se hacen con adendas, que también quedan firmadas.</Alert>}
        {mode === 'delete' && <Alert tone="amber">Se borrará este borrador. Esta acción no se puede deshacer.</Alert>}
        <dl className="space-y-3 text-sm">
          {noteFields(n.tipo).map((f) => (
            <div key={f.key}>
              <dt className="font-medium text-slate-700">{f.label}</dt>
              <dd className="whitespace-pre-wrap text-slate-900">{n.contenido[f.key]?.trim() || <span className="text-slate-400">—</span>}</dd>
            </div>
          ))}
        </dl>
        {n.adendas.length > 0 && (
          <div className="space-y-2 border-t border-slate-100 pt-3">
            <h3 className="text-sm font-semibold text-slate-800">Adendas</h3>
            {n.adendas.map((a) => (
              <div key={a.id} className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                <p className="mb-1 text-xs text-slate-500">{fmtDateTime(a.creada)} · {a.autor} {!a.integra && <span className="font-medium text-red-700">· no coincide con su firma</span>}</p>
                <p className="whitespace-pre-wrap">{a.texto}</p>
              </div>
            ))}
          </div>
        )}
        {mode === 'addendum' && (
          <Field label="Adenda" hint="Corrección o información posterior. Queda firmada con fecha y hora; no reemplaza el texto original.">
            <Textarea autoFocus value={addendum} maxLength={10000} onChange={(e) => setAddendum(e.target.value)} />
          </Field>
        )}
      </>}
    </Modal>
  );
}

function RequestModal({ patientId, colleagues, onClose }: { patientId: string; colleagues: TeamMember[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [authorId, setAuthorId] = useState(colleagues[0]?.profesionalId ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true); setError(null);
    try { await api(`/patients/${patientId}/share-requests`, { method: 'POST', body: { authorId, reason } }); setDone(true); qc.invalidateQueries({ queryKey: ['shares'] }); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Solicitar notas de un colega"
      footer={done ? <Button onClick={onClose}>Listo</Button> : <><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={reason.trim().length < 5 || !authorId} onClick={send}>Enviar solicitud</Button></>}>
      {done ? <Alert tone="green">Solicitud enviada. Si el autor la acepta, la propone a Dirección; te avisaremos cuando se apruebe.</Alert> : <>
        {error && <Alert>{error}</Alert>}
        <Field label="Profesional">
          <Select value={authorId} onChange={(e) => setAuthorId(e.target.value)}>
            {colleagues.map((c) => <option key={c.profesionalId} value={c.profesionalId}>{c.profesional}</option>)}
          </Select>
        </Field>
        <Field label="Motivo" hint="Para qué necesitas las notas. Lo leen el autor y Dirección.">
          <Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </>}
    </Modal>
  );
}

/** Propuesta del autor: con quién, qué notas y por cuánto tiempo. La aprueba Dirección. */
export function ShareTermsFields({ notes, scope, setScope, selected, setSelected, days, setDays, reason, setReason }: {
  notes: { id: string; session_date: string; kind: string }[]; scope: string; setScope: (v: string) => void;
  selected: string[]; setSelected: (v: string[]) => void; days: number; setDays: (v: number) => void; reason: string; setReason: (v: string) => void;
}) {
  return <>
    <Field label="¿Qué notas?">
      <Select value={scope} onChange={(e) => setScope(e.target.value)}>
        <option value="TODAS">Todas mis notas firmadas de este paciente (también las nuevas, mientras dure el acceso)</option>
        <option value="SELECCION">Solo las que elija</option>
      </Select>
    </Field>
    {scope === 'SELECCION' && (
      <div className="max-h-48 space-y-1 overflow-auto rounded-md border border-slate-200 p-2">
        {notes.map((n) => (
          <div key={n.id}><Checkbox label={`${fmtDay(n.session_date)} · ${NOTE_KIND[n.kind]}`} checked={selected.includes(n.id)}
            onChange={(v) => setSelected(v ? [...selected, n.id] : selected.filter((x) => x !== n.id))} /></div>
        ))}
      </div>
    )}
    <Field label="Vigencia (días)" hint="El acceso expira solo. Máximo 180 días.">
      <Input type="number" min={1} max={180} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-32" />
    </Field>
    <Field label="Motivo" hint="Lo lee Dirección para decidir.">
      <Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
    </Field>
  </>;
}

function ShareModal({ patientId, colleagues, notes, onClose }: { patientId: string; colleagues: TeamMember[]; notes: NoteItem[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [granteeId, setGranteeId] = useState(colleagues[0]?.profesionalId ?? '');
  const [scope, setScope] = useState('TODAS');
  const [selected, setSelected] = useState<string[]>([]);
  const [days, setDays] = useState(30);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true); setError(null);
    try {
      await api(`/patients/${patientId}/shares`, { method: 'POST', body: { granteeId, scope, noteIds: scope === 'SELECCION' ? selected : undefined, validDays: days, reason } });
      setDone(true); qc.invalidateQueries({ queryKey: ['shares'] });
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Compartir mis notas"
      footer={done ? <Button onClick={onClose}>Listo</Button> : <><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={reason.trim().length < 5} onClick={send}>Enviar a Dirección</Button></>}>
      {done ? <Alert tone="green">Propuesta enviada a Dirección. Cuando la apruebe, avisaremos a tu colega.</Alert> : <>
        {error && <Alert>{error}</Alert>}
        <Field label="Compartir con">
          <Select value={granteeId} onChange={(e) => setGranteeId(e.target.value)}>
            {colleagues.map((c) => <option key={c.profesionalId} value={c.profesionalId}>{c.profesional}</option>)}
          </Select>
        </Field>
        <ShareTermsFields notes={notes} scope={scope} setScope={setScope} selected={selected} setSelected={setSelected}
          days={days} setDays={setDays} reason={reason} setReason={setReason} />
      </>}
    </Modal>
  );
}
