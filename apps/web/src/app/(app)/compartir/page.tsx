'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '@/lib/api';
import { useCan, useMe } from '@/lib/session';
import { SHARE_STATUS, fmtDate, fmtDateTime } from '@/lib/labels';
import { Alert, Badge, Button, Card, Empty, Field, Modal, PageHeader, Spinner, Textarea } from '@/components/ui';
import { ShareTermsFields } from '@/components/clinical-notes';

interface Share {
  id: string; patient_id: string; status: string; scope: 'TODAS' | 'SELECCION' | null; notas_seleccionadas: number | null;
  valid_until: string | null; vigente: boolean; request_reason: string | null; proposal_reason: string | null; decision_reason: string | null;
  created_at: string; proposed_at: string | null; decided_at: string | null; revoked_at: string | null;
  author_id: string; grantee_id: string; requested_by: string; paciente: string; autor: string; receptor: string; decidido_por: string | null;
}
type Action = { share: Share; kind: 'propose' | 'decline' | 'approve' | 'reject' | 'revoke' };

/** Flujo D4: solicitudes, propuestas por aprobar y accesos vigentes. */
export default function SharesPage() {
  const me = useMe();
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery<Share[]>({ queryKey: ['shares'], queryFn: () => api('/shares') });
  const [action, setAction] = useState<Action | null>(null);
  const director = can('share:approve');
  // Al abrir esta página, los avisos que llevaban aquí ya se atendieron.
  useEffect(() => {
    api('/notifications/read-all', { method: 'POST', query: { link: '/compartir' } })
      .then(() => qc.invalidateQueries({ queryKey: ['notifications-count'] })).catch(() => undefined);
  }, [qc]);

  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <Alert>{errorText(q.error)}</Alert>;
  const all = q.data;
  const toApprove = director ? all.filter((s) => s.status === 'PROPUESTA') : [];
  const forMe = all.filter((s) => s.status === 'SOLICITADA' && s.author_id === me.id);
  const active = all.filter((s) => s.vigente);
  const pendingMine = all.filter((s) => (s.status === 'SOLICITADA' && s.grantee_id === me.id) || (s.status === 'PROPUESTA' && !director));
  const history = all.filter((s) => !toApprove.includes(s) && !forMe.includes(s) && !active.includes(s) && !pendingMine.includes(s));

  const row = (s: Share, actions?: ReactNode) => <ShareRow key={s.id} s={s} meId={me.id} actions={actions} />;
  const btn = (s: Share, kind: Action['kind'], label: string, variant: 'primary' | 'secondary' | 'danger' = 'secondary') =>
    <Button size="sm" variant={variant} onClick={() => setAction({ share: s, kind })}>{label}</Button>;

  return (
    <>
      <PageHeader title="Compartir notas" subtitle="Las notas detalladas se comparten solo con aprobación de Dirección y por tiempo limitado." />
      <div className="space-y-4">
        {director && (
          <Section title="Por aprobar" empty="No hay propuestas pendientes.">
            {toApprove.map((s) => row(s, <>{btn(s, 'reject', 'Rechazar', 'danger')}{btn(s, 'approve', 'Aprobar', 'primary')}</>))}
          </Section>
        )}
        {(forMe.length > 0 || !director) && (
          <Section title="Solicitudes de tus colegas" empty="Nadie te ha pedido tus notas.">
            {forMe.map((s) => row(s, <>{btn(s, 'decline', 'Declinar')}{btn(s, 'propose', 'Proponer a Dirección', 'primary')}</>))}
          </Section>
        )}
        <Section title="Accesos vigentes" empty="No hay accesos vigentes.">
          {active.map((s) => row(s, <>
            {s.grantee_id === me.id && <Link href={`/pacientes/${s.patient_id}?seccion=notas`} className="text-sm font-medium text-teal-800 hover:underline">Ver notas</Link>}
            {(s.author_id === me.id || director) && btn(s, 'revoke', 'Revocar', 'danger')}
          </>))}
        </Section>
        {pendingMine.length > 0 && (
          <Section title="En trámite" empty="">
            {pendingMine.map((s) => row(s, s.status === 'PROPUESTA' && s.author_id === me.id ? btn(s, 'revoke', 'Retirar propuesta') : undefined))}
          </Section>
        )}
        <Section title="Historial" empty="Sin movimientos anteriores.">{history.map((s) => row(s))}</Section>
      </div>
      {action && <ActionModal action={action} onClose={() => setAction(null)} onDone={() => { setAction(null); qc.invalidateQueries({ queryKey: ['shares'] }); }} />}
    </>
  );
}

function Section({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <Card title={title}>
      {children.length ? <ul className="-my-3 divide-y divide-slate-100">{children}</ul> : <p className="text-sm text-slate-500">{empty}</p>}
    </Card>
  );
}

function ShareRow({ s, meId, actions }: { s: Share; meId: string; actions?: ReactNode }) {
  const who = (id: string, name: string) => (id === meId ? 'ti' : name);
  const st = s.vigente ? { label: 'Vigente', tone: 'green' as const } : s.status === 'APROBADA' ? { label: 'Vencida', tone: 'slate' as const } : SHARE_STATUS[s.status];
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="min-w-0 space-y-0.5 text-sm">
        <p>
          <span className="font-medium">{s.paciente}</span> · notas de <span className="font-medium">{who(s.author_id, s.autor)}</span> para <span className="font-medium">{who(s.grantee_id, s.receptor)}</span>
          {' '}<Badge tone={st.tone}>{st.label}</Badge>
        </p>
        <p className="text-xs text-slate-500">
          {s.scope === 'TODAS' ? 'Todas las notas firmadas' : s.scope === 'SELECCION' ? `${s.notas_seleccionadas} nota(s) seleccionada(s)` : 'Alcance por definir'}
          {s.valid_until && ` · ${s.vigente ? 'hasta' : 'vigencia'} ${fmtDate(s.valid_until)}`}
          {s.decidido_por && ` · decidió ${s.decidido_por}`}
          {` · ${fmtDateTime(s.created_at)}`}
        </p>
        {s.request_reason && <p className="text-xs text-slate-600">Solicitud: “{s.request_reason}”</p>}
        {s.proposal_reason && <p className="text-xs text-slate-600">Propuesta: “{s.proposal_reason}”</p>}
        {s.decision_reason && <p className="text-xs text-slate-600">Respuesta: “{s.decision_reason}”</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </li>
  );
}

const TITLES: Record<Action['kind'], string> = {
  propose: 'Proponer a Dirección', decline: 'Declinar solicitud', approve: 'Aprobar acceso', reject: 'Rechazar propuesta', revoke: 'Revocar acceso',
};

function ActionModal({ action: { share: s, kind }, onClose, onDone }: { action: Action; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [scope, setScope] = useState('TODAS');
  const [selected, setSelected] = useState<string[]>([]);
  const [days, setDays] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const notes = useQuery<{ notas: { id: string; session_date: string; kind: string; status: string; author_id: string }[] }>({
    queryKey: ['notes', s.patient_id], queryFn: () => api(`/patients/${s.patient_id}/notes`), enabled: kind === 'propose' });
  const needsReason = kind === 'decline' || kind === 'reject' || kind === 'propose';

  async function submit() {
    setBusy(true); setError(null);
    const body = kind === 'propose'
      ? { scope, noteIds: scope === 'SELECCION' ? selected : undefined, validDays: days, reason }
      : { reason: reason || undefined };
    try { await api(`/shares/${s.id}/${kind}`, { method: 'POST', body }); onDone(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open onClose={onClose} title={TITLES[kind]}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button>
        <Button variant={kind === 'reject' || kind === 'revoke' ? 'danger' : 'primary'} loading={busy}
          disabled={needsReason && reason.trim().length < 5} onClick={submit}>{TITLES[kind]}</Button></>}>
      {error && <Alert>{error}</Alert>}
      <p className="text-sm text-slate-700">{s.paciente} · notas de {s.autor} para {s.receptor}</p>
      {kind === 'approve' && <Alert tone="blue">{s.receptor} podrá leer {s.scope === 'TODAS' ? 'todas las notas firmadas' : `${s.notas_seleccionadas} nota(s)`} de {s.autor} sobre este paciente hasta el {fmtDate(s.valid_until!)}. Cada lectura queda en la bitácora.</Alert>}
      {kind === 'propose' ? (notes.isLoading ? <Spinner /> : (
        <ShareTermsFields notes={(notes.data?.notas ?? []).filter((n) => n.status === 'FIRMADA' && n.author_id === s.author_id)}
          scope={scope} setScope={setScope} selected={selected} setSelected={setSelected} days={days} setDays={setDays} reason={reason} setReason={setReason} />
      )) : (
        <Field label={needsReason ? 'Motivo' : 'Comentario (opcional)'}><Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} /></Field>
      )}
    </Modal>
  );
}
