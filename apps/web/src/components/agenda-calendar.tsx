'use client';
import { useEffect, useRef, type MutableRefObject } from 'react';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import esLocale from '@fullcalendar/core/locales/es';
import type { CalendarApi, CalendarOptions } from '@fullcalendar/core';

/**
 * Calendario (solo en el navegador). Las opciones llegan armadas desde la página;
 * `apiRef` expone la API del calendario (refrescar, deseleccionar).
 */
export default function AgendaCalendar({ options, apiRef }: { options: CalendarOptions; apiRef: MutableRefObject<CalendarApi | null> }) {
  const ref = useRef<FullCalendar>(null);
  useEffect(() => {
    apiRef.current = ref.current?.getApi() ?? null;
    return () => { apiRef.current = null; };
  }, [apiRef]);
  return (
    <FullCalendar
      ref={ref}
      plugins={[timeGridPlugin, dayGridPlugin, interactionPlugin]}
      locale={esLocale}
      initialView="timeGridWeek"
      headerToolbar={{ left: 'prev,next today', center: 'title', right: 'timeGridDay,timeGridWeek,dayGridMonth' }}
      slotMinTime="07:00:00"
      slotMaxTime="21:00:00"
      slotDuration="00:30:00"
      // Bloques de cita de hora en punto a hora en punto: al arrastrar o seleccionar se encaja a la hora.
      snapDuration="01:00:00"
      slotLabelInterval="01:00"
      allDaySlot={false}
      nowIndicator
      firstDay={1}
      height="auto"
      expandRows
      eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
      slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
      {...options}
    />
  );
}
