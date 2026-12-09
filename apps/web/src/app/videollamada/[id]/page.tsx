'use client';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { api, errorText } from '@/lib/api';
import { Alert, Spinner } from '@/components/ui';
import { JitsiRoom } from '@/components/jitsi-room';

interface HostRoom { domain: string; room: string; jwt: string; displayName: string; startsAt: string; endsAt: string }

/** Sala del profesional, a pantalla completa (se abre en otra pestaña desde la cita). */
export default function HostVideoPage() {
  const { id } = useParams<{ id: string }>();
  const [state, setState] = useState<{ room?: HostRoom; error?: string; left?: boolean }>({});
  useEffect(() => { api<HostRoom>(`/appointments/${id}/video`).then((room) => setState({ room }), (e) => setState({ error: errorText(e) })); }, [id]);
  const leave = useCallback(() => setState((s) => ({ ...s, left: true })), []);
  if (state.error) return <Centered><Alert>{state.error}</Alert></Centered>;
  if (state.left) return <Centered><p className="text-slate-700">Saliste de la videollamada. Puedes cerrar esta pestaña.</p></Centered>;
  if (!state.room) return <Centered><Spinner label="Preparando la sala…" /></Centered>;
  return (
    <main className="flex h-screen flex-col">
      <p className="bg-teal-800 px-4 py-1.5 text-xs text-teal-50">
        Sala privada de la cita. El paciente espera en la sala de espera hasta que lo admitas. La sesión no se graba.
      </p>
      <div className="min-h-0 flex-1"><JitsiRoom {...state.room} moderator onLeave={leave} /></div>
    </main>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4"><div className="max-w-md">{children}</div></main>;
}
