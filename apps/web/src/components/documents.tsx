'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, Eraser, FileSignature, FileText, Mail, PenLine, Plus, Send, X } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe, isFrontDesk } from '@/lib/session';
import { CONSENT_KIND, DELIVERY_METHOD, LETTER_KIND, LETTER_STATUS, fmtDateTime } from '@/lib/labels';
import { Alert, Badge, Button, Card, Checkbox, Empty, Field, Input, Modal, Select, Spinner, Textarea, cx } from '@/components/ui';
import { CancelModal } from '@/components/medication';

// --- Cartas (D3) -----------------------------------------------------------
export interface Letter {
  id: string; pacienteId: string; paciente: string; tipo: string; titulo: string; destinatario: string; status: string; folio: string | null;
  firmante: string; firmanteId: string; solicitante: string; solicitada: string; aprobada: string | null; motivoRechazo: string | null;
  entrega: { en: string; medio: string; a: string; por: string } | null; cancelada: { en: string; motivo: string } | null;
  acciones: { editar: boolean; aprobar: boolean; entregar: boolean; imprimir: boolean; cancelar: boolean };
}
interface TeamMember { profesionalId: string; profesional: string; disciplina: string }

/** Lista de cartas con sus acciones; se usa en la ficha del paciente y en la bandeja «Cartas». */
export function LetterList({ letters, showPatient, onChanged }: { letters: Letter[]; showPatient?: boolean; onChanged: () => void }) {
  const [modal, setModal] = useState<null | { view: Letter } | { deliver: Letter } | { cancel: Letter }>(null);
  if (!letters.length) return <Empty>No hay cartas.</Empty>;
  return (
    <>
      <Card>
        <ul className="divide-y divide-slate-100">
          {letters.map((l) => {
            const st = LETTER_STATUS[l.status];
            return (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                    {l.titulo}<Badge tone={st.tone}>{st.label}</Badge>{l.folio && <span className="font-mono text-xs text-slate-500">{l.folio}</span>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {showPatient && <><span className="font-medium text-slate-700">{l.paciente}</span> · </>}
                    Para: {l.destinatario} · Firma: {l.firmante} · Solicitó {l.solicitante} el {fmtDateTime(l.solicitada)}
                  </p>
                  {l.entrega && <p className="text-xs text-emerald-700">Entregada {fmtDateTime(l.entrega.en)} · {DELIVERY_METHOD[l.entrega.medio]} a {l.entrega.a} · {l.entrega.por}</p>}
                  {l.motivoRechazo && <p className="text-xs text-slate-600">No aprobada: {l.motivoRechazo}</p>}
                  {l.cancelada && <p className="text-xs text-red-700">Cancelada {fmtDateTime(l.cancelada.en)}: {l.cancelada.motivo}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {(l.acciones.aprobar || l.acciones.editar) && <Button size="sm" onClick={() => setModal({ view: l })}>
                    <PenLine className="size-4" />{l.acciones.aprobar ? 'Revisar y aprobar' : 'Revisar'}</Button>}
                  {!l.acciones.aprobar && !l.acciones.editar && <Button size="sm" variant="secondary" onClick={() => setModal({ view: l })}>Ver</Button>}
                  {l.acciones.imprimir && <Button size="sm" variant="secondary" onClick={() => window.open(`/api/letters/${l.id}/pdf`, '_blank', 'noopener')}>
                    <FileText className="size-4" />PDF</Button>}
                  {l.acciones.entregar && <Button size="sm" onClick={() => setModal({ deliver: l })}><Send className="size-4" />Registrar entrega</Button>}
                  {l.acciones.cancelar && <Button size="sm" variant="ghost" onClick={() => setModal({ cancel: l })}><Ban className="size-4" />Cancelar</Button>}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
      {modal && 'view' in modal && <LetterModal letter={modal.view} onClose={() => setModal(null)} onChanged={onChanged} />}
      {modal && 'deliver' in modal && <DeliverModal letter={modal.deliver} onClose={() => setModal(null)} onDone={onChanged} />}
      {modal && 'cancel' in modal && <CancelModal title={`Cancelar carta${modal.cancel.folio ? ` ${modal.cancel.folio}` : ''}`}
        hint={modal.cancel.folio ? 'La carta conserva su folio y la verificación pública la mostrará como cancelada.' : 'La solicitud queda cancelada.'}
        url={`/letters/${modal.cancel.id}/cancel`} onClose={() => setModal(null)} onDone={onChanged} />}
    </>
  );
}

function LetterModal({ letter, onClose, onChanged }: { letter: Letter; onClose: () => void; onChanged: () => void }) {
  const q = useQuery<Letter & { cuerpo: string; integra: boolean; verificacion: string | null }>({ queryKey: ['letter', letter.id], queryFn: () => api(`/letters/${letter.id}`) });
  const [body, setBody] = useState<string | null>(null);
  const [addressee, setAddressee] = useState<string | null>(null);
  const [reject, setReject] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const d = q.data;
  useEffect(() => { if (d && body === null) { setBody(d.cuerpo); setAddressee(d.destinatario); } }, [d, body]);
  const dirty = d && (body !== d.cuerpo || addressee !== d.destinatario);
  const missing = /\[sin dato\]/.test(body ?? '');

  async function run(kind: string, fn: () => Promise<unknown>) {
    setBusy(kind); setError(null);
    try { await fn(); onChanged(); q.refetch(); return true; } catch (e) { setError(errorText(e)); return false; } finally { setBusy(null); }
  }
  const save = () => run('save', () => api(`/letters/${letter.id}`, { method: 'PATCH', body: { body, addressee } }));
  async function approve() {
    const ok = await run('approve', async () => {
      if (dirty) await api(`/letters/${letter.id}`, { method: 'PATCH', body: { body, addressee } });
      await api(`/letters/${letter.id}/approve`, { method: 'POST' });
    });
    if (ok) { onClose(); window.open(`/api/letters/${letter.id}/pdf`, '_blank', 'noopener'); }
  }
  async function doReject() {
    if (await run('reject', () => api(`/letters/${letter.id}/reject`, { method: 'POST', body: { reason: reject } }))) onClose();
  }

  const editable = !!d?.acciones.editar;
  return (
    <Modal open wide onClose={onClose} title={letter.titulo}
      footer={reject !== null ? <>
        <Button variant="secondary" onClick={() => setReject(null)}>Volver</Button>
        <Button variant="danger" loading={busy === 'reject'} onClick={doReject}>No aprobar</Button>
      </> : <>
        {d?.acciones.aprobar && <Button variant="ghost" className="mr-auto" onClick={() => setReject('')}><X className="size-4" />No aprobar…</Button>}
        <Button variant="secondary" onClick={onClose}>Cerrar</Button>
        {editable && dirty && <Button variant="secondary" loading={busy === 'save'} onClick={save}>Guardar cambios</Button>}
        {d?.acciones.aprobar && <Button loading={busy === 'approve'} disabled={missing} onClick={approve}><Check className="size-4" />Aprobar y firmar</Button>}
      </>}>
      {error && <Alert>{error}</Alert>}
      {q.isLoading || body === null ? <Spinner /> : !d ? <Alert>{errorText(q.error)}</Alert> : <>
        <p className="text-sm text-slate-600">{d.paciente} · firma {d.firmante} · <Badge tone={LETTER_STATUS[d.status].tone}>{LETTER_STATUS[d.status].label}</Badge></p>
        {!d.integra && <Alert>La carta no coincide con su huella digital. No la entregues y avisa a Dirección.</Alert>}
        {reject !== null ? (
          <Field label="¿Por qué no la apruebas? (lo verá quien la solicitó)"><Textarea value={reject} maxLength={500} onChange={(e) => setReject(e.target.value)} /></Field>
        ) : <>
          <Field label="Dirigida a">
            <Input value={addressee ?? ''} maxLength={200} disabled={!editable} onChange={(e) => setAddressee(e.target.value)} />
          </Field>
          <Field label="Texto" hint={editable ? 'Revisa los datos. Al aprobarla se asigna folio y queda firmada con tu cédula; ya no se puede cambiar.' : undefined}>
            <Textarea rows={12} value={body} maxLength={8000} disabled={!editable} onChange={(e) => setBody(e.target.value)} />
          </Field>
          {missing && editable && <Alert tone="amber">Hay datos marcados como «[sin dato]». Complétalos o elimínalos antes de aprobar.</Alert>}
          {d.verificacion && <p className="text-xs text-slate-500">Verificación pública: <a className="text-teal-800 underline" href={d.verificacion} target="_blank" rel="noopener">{d.verificacion}</a></p>}
        </>}
      </>}
    </Modal>
  );
}

function DeliverModal({ letter, onClose, onDone }: { letter: Letter; onClose: () => void; onDone: () => void }) {
  const [method, setMethod] = useState('IMPRESA');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try { await api(`/letters/${letter.id}/deliver`, { method: 'POST', body: { method, deliveredTo: to } }); onDone(); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title={`Entrega de ${letter.folio}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={save}>Registrar entrega</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">Imprime o descarga el PDF y entrégalo; aquí solo se registra cómo y a quién.</p>
      <Field label="Medio"><Select value={method} onChange={(e) => setMethod(e.target.value)} className="w-64">
        {Object.entries(DELIVERY_METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </Select></Field>
      <Field label={method === 'CORREO' ? 'Correo al que se envió' : 'Persona que la recibió'}>
        <Input value={to} maxLength={200} onChange={(e) => setTo(e.target.value)} placeholder={method === 'CORREO' ? 'correo@ejemplo.com' : 'La paciente / su madre, Laura Mena'} />
      </Field>
      {method === 'CORREO' && <p className="text-xs text-slate-500"><Mail className="mr-1 inline size-3.5" />Envía el PDF solo al correo registrado del paciente o al que él autorice por escrito.</p>}
    </Modal>
  );
}

function RequestLetterModal({ patientId, team, onClose, onDone }: { patientId: string; team: TeamMember[]; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const frontDesk = isFrontDesk(me);
  const signers = frontDesk ? team : team.filter((t) => t.profesionalId === me.id);
  const templates = useQuery<{ kind: string; title: string }[]>({ queryKey: ['letter-templates'], queryFn: () => api('/letter-templates') });
  const [kind, setKind] = useState('CONSTANCIA_ASISTENCIA');
  const [signer, setSigner] = useState(signers[0]?.profesionalId ?? '');
  const [addressee, setAddressee] = useState('A quien corresponda');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setError(null);
    try { await api(`/patients/${patientId}/letters`, { method: 'POST', body: { kind, signerId: signer, addressee } }); onDone(); onClose(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onClose={onClose} title="Solicitar carta"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!signer} onClick={save}>Solicitar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-600">La carta se arma con la plantilla y los datos de citas. {frontDesk ? 'El profesional la revisa y aprueba; después la entregas tú.' : 'La revisas, la apruebas y Recepción la entrega.'}</p>
      <Field label="Tipo"><Select value={kind} onChange={(e) => setKind(e.target.value)} className="w-72">
        {(templates.data ?? Object.keys(LETTER_KIND).map((k) => ({ kind: k, title: LETTER_KIND[k] }))).map((t) => <option key={t.kind} value={t.kind}>{LETTER_KIND[t.kind] ?? t.title}</option>)}
      </Select></Field>
      <Field label="Firma"><Select value={signer} onChange={(e) => setSigner(e.target.value)} className="w-72">
        {!signers.length && <option value="">— Sin profesionales en el equipo —</option>}
        {signers.map((t) => <option key={t.profesionalId} value={t.profesionalId}>{t.profesional}</option>)}
      </Select></Field>
      <Field label="Dirigida a"><Input value={addressee} maxLength={200} onChange={(e) => setAddressee(e.target.value)} /></Field>
    </Modal>
  );
}

// --- Firma autógrafa --------------------------------------------------------
/** Lienzo para firmar con dedo, lápiz o ratón. Entrega un PNG (data URL) o null si está vacío. */
export function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const strokes = useRef(0);
  useEffect(() => {
    const c = ref.current!;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    c.width = c.offsetWidth * ratio; c.height = c.offsetHeight * ratio;
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0f172a';
  }, []);
  const pos = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
  function start(e: React.PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const ctx = e.currentTarget.getContext('2d')!; const [x, y] = pos(e);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y + 0.1); ctx.stroke();
  }
  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const ctx = e.currentTarget.getContext('2d')!; const [x, y] = pos(e);
    ctx.lineTo(x, y); ctx.stroke();
  }
  function end() {
    if (!drawing.current) return;
    drawing.current = false; strokes.current++;
    onChange(strokes.current >= 1 ? exportPng(ref.current!) : null);
  }
  function clear() {
    const c = ref.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    strokes.current = 0; onChange(null);
  }
  return (
    <div>
      <div className="relative rounded-lg border-2 border-dashed border-slate-300 bg-white">
        <canvas ref={ref} className="block h-44 w-full touch-none cursor-crosshair" aria-label="Área para firmar"
          onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerLeave={end} onPointerCancel={end} />
        <div className="pointer-events-none absolute inset-x-8 bottom-8 border-b border-slate-300" />
        <span className="pointer-events-none absolute bottom-2 left-8 text-xs text-slate-400">Firme sobre la línea</span>
      </div>
      <Button size="sm" variant="ghost" className="mt-1" onClick={clear}><Eraser className="size-4" />Borrar y volver a firmar</Button>
    </div>
  );
}

/** PNG con fondo blanco (el PDF no maneja bien la transparencia en todos los visores). */
function exportPng(c: HTMLCanvasElement) {
  const out = document.createElement('canvas');
  out.width = c.width; out.height = c.height;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(c, 0, 0);
  return out.toDataURL('image/png');
}

// --- Consentimientos (D6) -------------------------------------------------
interface Consent { id: string; tipo: string; titulo: string; version: number; firmante: string; firmaComo: string; firmado: string;
  recabadoPor: string; status: 'VIGENTE' | 'REVOCADO'; revocado: { en: string; por: string; motivo: string } | null }
interface ConsentsData { menor: boolean; tutores: { id: string; nombre: string; parentesco: string }[]; pendientes: string[]; consentimientos: Consent[] }

function ConsentsSection({ patientId, readOnly }: { patientId: string; readOnly: boolean }) {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery<ConsentsData>({ queryKey: ['consents', patientId], queryFn: () => api(`/patients/${patientId}/consents`) });
  const [modal, setModal] = useState<null | { sign: string } | { revoke: Consent }>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['consents', patientId] });
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <Alert>{errorText(q.error)}</Alert>;
  const d = q.data;
  const canCollect = can('consents:collect') && !readOnly;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-slate-900">Consentimientos informados</h2>
          <p className="text-sm text-slate-600">{d.menor ? 'Paciente menor de edad: firma su madre, padre o tutor autorizado.' : 'Los firma el paciente en la pantalla o tableta.'}</p>
        </div>
        {canCollect && <Button variant="secondary" onClick={() => setModal({ sign: d.pendientes[0] ?? 'TELECONSULTA' })}><Plus className="size-4" />Recabar consentimiento</Button>}
      </div>
      {d.pendientes.length > 0 && (
        <Alert tone="amber">
          <span className="font-medium">Pendientes: </span>
          {d.pendientes.map((k, i) => (
            <span key={k}>{i > 0 && ' · '}{canCollect
              ? <button className="font-medium underline" onClick={() => setModal({ sign: k })}>{CONSENT_KIND[k]}</button> : CONSENT_KIND[k]}</span>
          ))}
        </Alert>
      )}
      {!d.consentimientos.length ? <Empty>No hay consentimientos firmados.</Empty> : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {d.consentimientos.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <p className={cx('font-medium text-slate-900', c.status === 'REVOCADO' && 'line-through')}>{c.titulo}
                    <span className="ml-2 text-xs font-normal text-slate-500">v{c.version}</span></p>
                  <p className="text-xs text-slate-500">Firmó {c.firmante} ({c.firmaComo}) el {fmtDateTime(c.firmado)} · recabó {c.recabadoPor}</p>
                  {c.revocado && <p className="text-xs text-red-700">Revocado {fmtDateTime(c.revocado.en)} por {c.revocado.por}: {c.revocado.motivo}</p>}
                </div>
                <div className="flex gap-2">
                  <Badge tone={c.status === 'VIGENTE' ? 'green' : 'red'}>{c.status === 'VIGENTE' ? 'Vigente' : 'Revocado'}</Badge>
                  <Button size="sm" variant="secondary" onClick={() => window.open(`/api/consents/${c.id}/pdf`, '_blank', 'noopener')}><FileText className="size-4" />PDF</Button>
                  {can('consents:manage') && c.status === 'VIGENTE' && <Button size="sm" variant="ghost" onClick={() => setModal({ revoke: c })}><Ban className="size-4" />Revocar</Button>}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {modal && 'sign' in modal && <SignConsentModal patientId={patientId} data={d} initialKind={modal.sign} onClose={() => setModal(null)} onDone={refresh} />}
      {modal && 'revoke' in modal && <CancelModal title={`Revocar: ${modal.revoke.titulo}`}
        hint="Registra la revocación cuando el paciente o su tutor la pidan (de preferencia por escrito). El documento firmado se conserva."
        url={`/consents/${modal.revoke.id}/revoke`} onClose={() => setModal(null)} onDone={refresh} />}
    </section>
  );
}

function SignConsentModal({ patientId, data, initialKind, onClose, onDone }:
  { patientId: string; data: ConsentsData; initialKind: string; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState(initialKind);
  const [signer, setSigner] = useState(data.menor ? (data.tutores[0]?.id ?? '') : 'PACIENTE');
  const [png, setPng] = useState<string | null>(null);
  const [read, setRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const body = signer === 'PACIENTE' ? { kind, signerKind: 'PACIENTE' } : { kind, signerKind: 'TUTOR', guardianId: signer };
  const preview = useQuery<{ templateId: string; version: number; titulo: string; texto: string; firmante: string }>({
    queryKey: ['consent-preview', patientId, kind, signer], enabled: !!signer,
    queryFn: () => api(`/patients/${patientId}/consents/preview`, { method: 'POST', body }) });
  async function sign() {
    setBusy(true); setError(null);
    try {
      const r = await api<{ id: string }>(`/patients/${patientId}/consents`, { method: 'POST', body: { ...body, templateId: preview.data!.templateId, signature: png } });
      onDone(); onClose();
      window.open(`/api/consents/${r.id}/pdf`, '_blank', 'noopener');
    } catch (e) { setError(errorText(e)); preview.refetch(); } finally { setBusy(false); }
  }
  return (
    <Modal open wide onClose={onClose} title="Recabar consentimiento"
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button loading={busy} disabled={!png || !read || !preview.data} onClick={sign}><FileSignature className="size-4" />Guardar firma</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Field label="Documento"><Select value={kind} onChange={(e) => { setKind(e.target.value); setRead(false); }} className="w-80">
          {Object.entries(CONSENT_KIND).map(([k, v]) => <option key={k} value={k}>{v}{data.pendientes.includes(k) ? ' (pendiente)' : ''}</option>)}
        </Select></Field>
        <Field label="Firma"><Select value={signer} onChange={(e) => { setSigner(e.target.value); setRead(false); }} className="w-72">
          {!data.menor && <option value="PACIENTE">El paciente</option>}
          {data.tutores.map((g) => <option key={g.id} value={g.id}>{g.nombre} ({g.parentesco})</option>)}
          {data.menor && !data.tutores.length && <option value="">— Sin tutores autorizados —</option>}
        </Select></Field>
      </div>
      {data.menor && !data.tutores.length && <Alert tone="amber">Registra primero a un tutor con permiso de firmar consentimientos en «Datos y agenda».</Alert>}
      {preview.isLoading && signer ? <Spinner /> : preview.data && <>
        <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-4">
          <p className="mb-2 font-semibold text-slate-900">{preview.data.titulo} <span className="text-xs font-normal text-slate-500">versión {preview.data.version}</span></p>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{preview.data.texto}</p>
        </div>
        <Checkbox label={`${preview.data.firmante} leyó el texto completo y pudo hacer preguntas`} checked={read} onChange={setRead} />
        <SignaturePad onChange={setPng} />
      </>}
      {preview.error && <Alert>{errorText(preview.error)}</Alert>}
    </Modal>
  );
}

/** Pestaña «Documentos» del paciente: consentimientos y cartas. Recepción también la ve. */
export function DocumentsSection({ patientId, team, readOnly }: { patientId: string; team: TeamMember[]; readOnly: boolean }) {
  const can = useCan();
  const qc = useQueryClient();
  const letters = useQuery<Letter[]>({ queryKey: ['patient-letters', patientId], queryFn: () => api(`/patients/${patientId}/letters`) });
  const [requesting, setRequesting] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['patient-letters', patientId] }); qc.invalidateQueries({ queryKey: ['letters'] }); };
  return (
    <div className="space-y-6">
      {can('consents:read') && <ConsentsSection patientId={patientId} readOnly={readOnly} />}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-slate-900">Cartas y constancias</h2>
            <p className="text-sm text-slate-600">Las aprueba y firma el profesional; Recepción las imprime o envía. Las ven solo Recepción, Dirección, quien la pidió y quien firma.</p>
          </div>
          {can('letters:draft') && <Button variant="secondary" onClick={() => setRequesting(true)}><Plus className="size-4" />Solicitar carta</Button>}
        </div>
        {letters.isLoading ? <Spinner /> : letters.error ? <Alert>{errorText(letters.error)}</Alert> : <LetterList letters={letters.data ?? []} onChanged={refresh} />}
      </section>
      {requesting && <RequestLetterModal patientId={patientId} team={team} onClose={() => setRequesting(false)} onDone={refresh} />}
    </div>
  );
}
