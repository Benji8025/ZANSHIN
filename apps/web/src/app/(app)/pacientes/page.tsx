'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe, isFrontDesk } from '@/lib/session';
import { useProfessionals, professionalName } from '@/lib/queries';
import { DISCIPLINE, PATIENT_STATUS, age, fullName } from '@/lib/labels';
import { Alert, Badge, Button, Empty, Input, Modal, PageHeader, Select, Spinner, Table } from '@/components/ui';
import { GuardianList, PatientFields, emptyPatient, guardianBody, patientBody, useIsMinor, type GuardianDraft } from '@/components/patient-form';

interface Row {
  id: string; first_name: string; last_name: string; second_last_name: string | null; birth_date: string | null; es_menor: boolean;
  phone: string | null; global_status: string; acceso: 'EDICION' | 'SOLO_LECTURA';
  equipo_tratante: { profesional: string; disciplina: string; status: string }[];
}

export default function PatientsPage() {
  const me = useMe();
  const can = useCan();
  const frontDesk = isFrontDesk(me);
  const pros = useProfessionals();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  useEffect(() => { const t = setTimeout(() => { setTerm(q); setPage(0); }, 300); return () => clearTimeout(t); }, [q]);

  const list = useQuery<{ total: number; items: Row[] }>({
    queryKey: ['patients', term, status, professionalId, page],
    queryFn: () => api('/patients', { query: { q: term, status, professionalId, limit: 50, offset: page * 50 } }),
  });

  return (
    <>
      <PageHeader title="Pacientes" subtitle={frontDesk ? 'Todos los pacientes de la clínica' : 'Tus pacientes'}
        actions={can('patients:create') && <Button onClick={() => setCreating(true)}><Plus className="size-4" />Nuevo paciente</Button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
          <Input className="pl-8" placeholder="Buscar por nombre, teléfono o CURP…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select className="w-48" value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }} aria-label="Status">
          <option value="">Todos los status</option>
          {Object.entries(PATIENT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </Select>
        {frontDesk && (
          <Select className="w-56" value={professionalId} onChange={(e) => { setProfessionalId(e.target.value); setPage(0); }} aria-label="Profesional">
            <option value="">Todos los profesionales</option>
            {pros.data?.map((p) => <option key={p.id} value={p.id}>{professionalName(p)}</option>)}
          </Select>
        )}
      </div>
      {list.isLoading ? <Spinner /> : list.error ? <Alert>{errorText(list.error)}</Alert> : !list.data?.items.length ? (
        <Empty>{q || status || professionalId ? 'No hay pacientes que coincidan con la búsqueda.'
          : can('patients:read_all') ? 'Aún no hay pacientes registrados.' : 'Aún no tienes pacientes asignados. Recepción o Dirección te los asignan.'}</Empty>
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white shadow-xs">
          <Table head={['Paciente', 'Edad', 'Teléfono', 'Status', 'Equipo tratante']}>
            {list.data.items.map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <td className="px-3 py-2">
                  <Link href={`/pacientes/${p.id}`} className="font-medium text-teal-800 hover:underline">{fullName(p)}</Link>
                  {p.acceso === 'SOLO_LECTURA' && <span className="ml-2"><Badge>Solo lectura</Badge></span>}
                </td>
                <td className="px-3 py-2 text-slate-600">{age(p.birth_date) ?? '—'}{p.es_menor && <span className="ml-1 text-xs text-amber-700">(menor)</span>}</td>
                <td className="px-3 py-2 text-slate-600">{p.phone ?? '—'}</td>
                <td className="px-3 py-2"><Badge tone={PATIENT_STATUS[p.global_status].tone}>{PATIENT_STATUS[p.global_status].label}</Badge></td>
                <td className="px-3 py-2 text-slate-600">
                  {p.equipo_tratante.length ? p.equipo_tratante.map((e) => `${e.profesional} (${DISCIPLINE[e.disciplina]})`).join(', ') : <span className="text-slate-400">Sin asignar</span>}
                </td>
              </tr>
            ))}
          </Table>
          <div className="flex items-center justify-between border-t border-slate-100 px-3 py-2 text-sm text-slate-600">
            <span>{list.data.total} pacientes</span>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</Button>
              <Button size="sm" variant="secondary" disabled={(page + 1) * 50 >= list.data.total} onClick={() => setPage(page + 1)}>Siguiente</Button>
            </div>
          </div>
        </div>
      )}
      <NewPatientModal open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function NewPatientModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const pros = useProfessionals();
  const [draft, setDraft] = useState(emptyPatient());
  const [guardians, setGuardians] = useState<GuardianDraft[]>([]);
  const [assignTo, setAssignTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const minor = useIsMinor(draft.birthDate);
  useEffect(() => { if (open) { setDraft(emptyPatient()); setGuardians([]); setAssignTo(''); setError(null); } }, [open]);

  async function submit() {
    setBusy(true); setError(null);
    try {
      const p = await api<{ id: string }>('/patients', { method: 'POST', body: {
        ...patientBody(draft, 'create'), guardians: guardians.map(guardianBody), assignTo: assignTo ? [assignTo] : [] } });
      onClose();
      router.push(`/pacientes/${p.id}`);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onClose={onClose} title="Nuevo paciente" wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} onClick={submit}>Registrar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <PatientFields value={draft} onChange={setDraft} />
      <div>
        <h3 className="mb-2 text-sm font-semibold text-slate-800">Tutores {minor && <span className="font-normal text-amber-700">· obligatorio para menores de edad</span>}</h3>
        <GuardianList value={guardians} onChange={setGuardians} required={minor} />
      </div>
      <div className="max-w-sm">
        <label className="block space-y-1">
          <span className="text-sm font-medium text-slate-700">Asignar a (opcional)</span>
          <Select value={assignTo} onChange={(e) => setAssignTo(e.target.value)}>
            <option value="">Sin asignar por ahora</option>
            {pros.data?.map((p) => <option key={p.id} value={p.id}>{professionalName(p)}</option>)}
          </Select>
        </label>
      </div>
    </Modal>
  );
}
