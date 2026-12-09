'use client';
import { useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useStaff } from '@/lib/queries';
import { AUDIT_ACTION, fmtDateTime } from '@/lib/labels';
import { Alert, Button, Empty, Field, Input, PageHeader, Select, Spinner, Table } from '@/components/ui';

interface Entry {
  id: string; occurred_at: string; actor_name: string | null; actor_roles: string | null; action: string;
  entity_type: string; entity_id: string | null; patient_id: string | null; access_basis: string | null; ip: string | null;
  details: Record<string, unknown>;
}
const ENTITY: Record<string, string> = {
  patient: 'Paciente', patients: 'Paciente', user: 'Usuario', users: 'Usuario', user_roles: 'Roles', professional_profiles: 'Perfil profesional',
  care_assignments: 'Equipo tratante', patient_guardians: 'Tutor', appointments: 'Cita', reminders: 'Recordatorio', reminder: 'Recordatorio', invoice: 'Factura', invoices: 'Factura', tax_profile: 'Datos fiscales', patient_tax_profiles: 'Datos fiscales',
  work_schedules: 'Horario', schedule_blocks: 'Bloqueo', rooms: 'Consultorio', service_types: 'Servicio', message_templates: 'Plantilla',
  audit_log: 'Bitácora', session: 'Sesión',
  clinical_summary: 'Ficha clínica', clinical_summaries: 'Ficha clínica', diagnoses: 'Diagnóstico', clinical_note: 'Nota de sesión',
  clinical_notes: 'Nota de sesión', note_addenda: 'Adenda', note_share: 'Compartición de notas', note_shares: 'Compartición de notas',
  prescription: 'Receta', prescriptions: 'Receta', patient_medications: 'Medicamento', medical_study: 'Estudio', medical_studies: 'Estudio',
  study_file: 'Archivo de estudio', study_files: 'Archivo de estudio', clinic: 'Datos de la clínica', clinics: 'Datos de la clínica',
  psychometric_results: 'Prueba psicométrica', psychometric_files: 'Archivo de prueba', psychometric_file: 'Archivo de prueba',
  evaluation_report: 'Informe de evaluación', evaluation_reports: 'Informe de evaluación', letter: 'Carta', letters: 'Carta',
  letter_templates: 'Plantilla de carta', consent: 'Consentimiento', consents: 'Consentimiento', consent_templates: 'Texto de consentimiento',
  account: 'Estado de cuenta', charge: 'Cargo', charges: 'Cargo', payment: 'Pago', payments: 'Pago', package: 'Paquete',
  patient_packages: 'Paquete', cash_session: 'Caja', cash_sessions: 'Caja',
};
const BASIS: Record<string, string> = {
  DIRECCION: 'Dirección', RECEPCION: 'Recepción', EQUIPO_TRATANTE: 'Equipo tratante', EQUIPO_TRATANTE_ANTERIOR: 'Equipo tratante anterior',
  AUTOR: 'Autor del documento', SOLICITANTE: 'Quien solicitó la carta', CAJA: 'Caja (cobros)',
};
/** «CONCESION:<id>» → texto legible; el id completo queda en el título para rastrearlo. */
const basisLabel = (b: string) => (b.startsWith('CONCESION:') ? 'Notas compartidas (aprobado)' : BASIS[b] ?? b);

export default function AuditPage() {
  const staff = useStaff();
  const [actorId, setActorId] = useState('');
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = { actorId, action, from: from ? new Date(`${from}T00:00:00`).toISOString() : '', to: to ? new Date(`${to}T23:59:59`).toISOString() : '' };

  const log = useInfiniteQuery<{ items: Entry[]; nextBefore: string | null }>({
    queryKey: ['audit', query],
    queryFn: ({ pageParam }) => api('/audit', { query: { ...query, before: pageParam as string | undefined, limit: 100 } }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const verify = useQuery<{ integra: boolean; primerRegistroAlterado: string | null }>({
    queryKey: ['audit-verify'], queryFn: () => api('/audit/verify'), enabled: false });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <>
      <PageHeader title="Bitácora de auditoría" subtitle="Quién vio o modificó qué y cuándo. Los registros no se pueden editar ni borrar."
        actions={<Button variant="secondary" loading={verify.isFetching} onClick={() => verify.refetch()}>Verificar integridad</Button>} />
      {verify.data && (
        <div className="mb-3">
          {verify.data.integra
            ? <Alert tone="green"><ShieldCheck className="mr-1 inline size-4" />La bitácora está íntegra: ningún registro fue alterado.</Alert>
            : <Alert><ShieldAlert className="mr-1 inline size-4" />Se detectó una alteración a partir del registro #{verify.data.primerRegistroAlterado}. Contacta al responsable técnico.</Alert>}
        </div>
      )}
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Field label="Usuario"><Select value={actorId} onChange={(e) => setActorId(e.target.value)}>
          <option value="">Todos</option>{staff.data?.map((s) => <option key={s.id} value={s.id}>{s.display_name ?? s.full_name}</option>)}</Select></Field>
        <Field label="Acción"><Select value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Todas</option>{Object.entries(AUDIT_ACTION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {log.isLoading ? <Spinner /> : log.error ? <Alert>{errorText(log.error)}</Alert> : !items.length ? <Empty>Sin registros.</Empty> : (
        <div className="rounded-lg border border-slate-200 bg-white shadow-xs">
          <Table head={['Fecha', 'Usuario', 'Acción', 'Sobre', 'Base de acceso', 'Detalle', 'IP']}>
            {items.map((e) => (
              <tr key={e.id} className="align-top">
                <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{fmtDateTime(e.occurred_at)}</td>
                <td className="px-3 py-1.5">{e.actor_name ?? <span className="text-slate-400">Sistema</span>}</td>
                <td className="px-3 py-1.5">{AUDIT_ACTION[e.action] ?? e.action}</td>
                <td className="px-3 py-1.5">{ENTITY[e.entity_type] ?? e.entity_type}{e.patient_id && e.entity_type !== 'patients' && e.entity_type !== 'patient' ? ' (de un paciente)' : ''}</td>
                <td className="px-3 py-1.5 text-slate-600">{e.access_basis ? <span title={e.access_basis}>{basisLabel(e.access_basis)}</span> : '—'}</td>
                <td className="px-3 py-1.5 text-xs text-slate-500">{Object.keys(e.details).length ? formatDetails(e.details) : ''}</td>
                <td className="px-3 py-1.5 font-mono text-xs text-slate-500">{e.ip ?? ''}</td>
              </tr>
            ))}
          </Table>
          {log.hasNextPage && <div className="border-t border-slate-100 p-3 text-center">
            <Button variant="secondary" size="sm" loading={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>Cargar más</Button></div>}
        </div>
      )}
    </>
  );
}

function formatDetails(d: Record<string, unknown>): string {
  if (Array.isArray(d.columns)) return `Campos: ${(d.columns as string[]).join(', ')}`;
  return Object.entries(d).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(' · ');
}
