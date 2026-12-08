'use client';
import { useCallback, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { CalendarApi, CalendarOptions, EventInput, EventSourceFuncArg } from '@fullcalendar/core';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useCan, useMe } from '@/lib/session';
import { useProfessionals, professionalName } from '@/lib/queries';
import { APPOINTMENT_STATUS, BLOCK_KIND } from '@/lib/labels';
import { Alert, Button, PageHeader, Select, Spinner } from '@/components/ui';
import { AppointmentModal, NewAppointmentModal, type Appointment } from '@/components/appointment-modals';

const AgendaCalendar = dynamic(() => import('@/components/agenda-calendar'), { ssr: false, loading: () => <Spinner /> });

export default function AgendaPage() {
  const me = useMe();
  const can = useCan();
  const seesAll = can('agenda:read_all');
  const canManage = can('agenda:manage_all', 'agenda:manage_own');
  const pros = useProfessionals();
  const calRef = useRef<CalendarApi | null>(null);

  const [professionalId, setProfessionalId] = useState<string>(seesAll ? '' : me.id);
  const [selected, setSelected] = useState<Appointment | null>(null);
  const [newAt, setNewAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  const schedules = useQuery<{ professional_id: string; weekday: number; start_time: string; end_time: string }[]>({
    queryKey: ['schedules', professionalId],
    queryFn: () => api('/schedules', { query: { professionalId } }),
    enabled: !!professionalId,
  });

  const refetch = useCallback(() => calRef.current?.refetchEvents(), []);

  const fetchEvents = useCallback(async (info: EventSourceFuncArg): Promise<EventInput[]> => {
    const query = { from: info.start.toISOString(), to: info.end.toISOString(), professionalId: professionalId || undefined };
    const [appointments, blocks] = await Promise.all([
      api<Appointment[]>('/appointments', { query }),
      api<{ id: string; start: string; end: string; kind: string; reason: string | null; professional_id: string }[]>('/blocks', { query }),
    ]);
    const color = (id: string, fallback: string | null) => pros.data?.find((p) => p.id === id)?.calendar_color ?? fallback ?? '#0f766e';
    return [
      ...appointments.map((a) => ({
        id: a.id, start: a.start, end: a.end,
        title: `${a.paciente}${professionalId ? '' : ` · ${a.profesional}`}`,
        // Programada: fondo tenue y texto del color del profesional; confirmada en adelante: sólido.
        ...(a.status === 'PROGRAMADA'
          ? { backgroundColor: `color-mix(in srgb, ${color(a.professional_id, a.color)} 14%, white)`, textColor: color(a.professional_id, a.color) }
          : { backgroundColor: color(a.professional_id, a.color) }),
        borderColor: color(a.professional_id, a.color),
        classNames: [`cita-${a.status.toLowerCase()}`],
        editable: canManage && ['PROGRAMADA', 'CONFIRMADA'].includes(a.status),
        extendedProps: { appointment: a },
      })),
      ...blocks.map((b) => ({
        id: `block-${b.id}`, start: b.start, end: b.end, display: 'background',
        title: `${BLOCK_KIND[b.kind]}${b.reason ? `: ${b.reason}` : ''}`, color: '#94a3b8',
      })),
    ];
  }, [professionalId, pros.data, canManage]);

  const businessHours = useMemo(() => (schedules.data ?? []).map((s) => ({
    daysOfWeek: [s.weekday % 7], startTime: s.start_time, endTime: s.end_time,
  })), [schedules.data]);

  async function move(id: string, start: Date, end: Date | null, revert: () => void) {
    setError(null);
    try {
      await api(`/appointments/${id}`, { method: 'PATCH', body: {
        start: start.toISOString(),
        durationMinutes: end ? Math.round((end.getTime() - start.getTime()) / 60_000) : undefined,
        allowOutsideSchedule: true,
      } });
      refetch();
    } catch (e) { revert(); setError(errorText(e)); }
  }

  return (
    <>
      <PageHeader title="Agenda" subtitle={seesAll ? 'Agenda general de la clínica' : 'Tu agenda'}
        actions={<>
          {seesAll && (
            <Select value={professionalId} onChange={(e) => { setProfessionalId(e.target.value); }} className="w-56" aria-label="Profesional">
              <option value="">Todos los profesionales</option>
              {pros.data?.map((p) => <option key={p.id} value={p.id}>{professionalName(p)}</option>)}
            </Select>
          )}
          {canManage && <Button onClick={() => setNewAt(new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000))}><Plus className="size-4" />Nueva cita</Button>}
        </>} />
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-slate-600">
        {Object.entries(APPOINTMENT_STATUS).map(([k, v]) => (
          <span key={k} className="inline-flex items-center gap-1">
            <span className={`inline-block h-3 w-4 rounded-sm ${k === 'PROGRAMADA' ? 'border border-dashed border-teal-700 bg-teal-50' : 'bg-teal-700'} ${['CANCELO', 'NO_ASISTIO'].includes(k) ? 'opacity-50' : ''}`} />
            {v.label}
          </span>
        ))}
      </div>
      <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-xs">
        <AgendaCalendar key={professionalId} apiRef={calRef} options={{
          events: fetchEvents,
          businessHours: professionalId ? businessHours : { daysOfWeek: [1, 2, 3, 4, 5, 6], startTime: '08:00', endTime: '20:00' },
          selectable: canManage,
          selectMirror: true,
          select: (s) => { setNewAt(s.start); calRef.current?.unselect(); },
          eventClick: (c) => { const a = c.event.extendedProps.appointment as Appointment | undefined; if (a) setSelected(a); },
          eventDrop: (d) => move(d.event.id, d.event.start!, d.event.end, d.revert),
          eventResize: (d) => move(d.event.id, d.event.start!, d.event.end, d.revert),
          eventDidMount: (m) => { const a = m.event.extendedProps.appointment as Appointment | undefined;
            if (a) m.el.title = `${a.paciente} · ${a.servicio} · ${APPOINTMENT_STATUS[a.status].label}`; },
        } satisfies CalendarOptions} />
      </div>
      <NewAppointmentModal open={!!newAt} onClose={() => setNewAt(null)} onCreated={refetch}
        initialStart={newAt ?? undefined} initialProfessionalId={professionalId || undefined} />
      <AppointmentModal appointment={selected} onClose={() => setSelected(null)} onChanged={refetch} />
    </>
  );
}
