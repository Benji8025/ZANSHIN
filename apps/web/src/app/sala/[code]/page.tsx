'use client';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { CalendarClock, CircleAlert, Video } from 'lucide-react';
import { Button, Spinner } from '@/components/ui';
import { JitsiRoom } from '@/components/jitsi-room';

interface Guest {
  state: 'ABIERTA' | 'TEMPRANO' | 'TERMINADA' | 'CANCELADA'; clinic: string; professional: string; startsAt: string; endsAt: string;
  timezone: string; opensAt?: string; domain?: string; room?: string; jwt?: string; displayName?: string;
}

const when = (iso: string, tz: string) => new Intl.DateTimeFormat('es-MX', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long',
  hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** Página pública del paciente para entrar a su consulta en línea. Sin cuenta; el enlace es personal. */
export default function GuestVideoPage() {
  const { code } = useParams<{ code: string }>();
  const [g, setG] = useState<Guest | { error: string } | null>(null);
  const [joined, setJoined] = useState(false);
  const [left, setLeft] = useState(false);
  const load = useCallback(() => {
    fetch(`/api/public/video/${encodeURIComponent(code)}`, { cache: 'no-store', credentials: 'omit' })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (r.ok) return setG(body);
        setG({ error: r.status === 429 ? 'Demasiados intentos. Espera un minuto.' : body.message ?? 'El enlace no es válido.' });
      })
      .catch(() => setG({ error: 'No se pudo conectar. Revisa tu internet.' }));
  }, [code]);
  useEffect(() => { load(); }, [load]);
  // Si llegó temprano, vuelve a consultar cuando abra la sala.
  useEffect(() => {
    if (!g || 'error' in g || g.state !== 'TEMPRANO' || !g.opensAt) return;
    const ms = Math.min(Math.max(new Date(g.opensAt).getTime() - Date.now() + 2000, 5000), 30 * 60_000);
    const t = setTimeout(load, ms);
    return () => clearTimeout(t);
  }, [g, load]);
  const leave = useCallback(() => setLeft(true), []);

  if (g && !('error' in g) && g.state === 'ABIERTA' && joined && !left) {
    return <main className="h-screen"><JitsiRoom domain={g.domain!} room={g.room!} jwt={g.jwt!} displayName={g.displayName!} moderator={false} onLeave={leave} /></main>;
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        {!g && <Spinner label="Verificando tu enlace…" />}
        {g && 'error' in g && <><CircleAlert className="mx-auto mb-2 size-10 text-amber-600" /><p className="font-medium text-slate-900">{g.error}</p></>}
        {g && !('error' in g) && <>
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-800">{g.clinic}</p>
          <h1 className="mt-1 text-lg font-semibold text-slate-900">Consulta en línea con {g.professional}</h1>
          <p className="mt-1 text-sm text-slate-600">{when(g.startsAt, g.timezone)}</p>
          {left ? <p className="mt-5 text-slate-700">Saliste de la consulta. Si fue por error, vuelve a entrar.</p> : null}
          {g.state === 'ABIERTA' && <div className="mt-5 space-y-3">
            <Button onClick={() => { setLeft(false); setJoined(true); }}><Video className="size-4" />{left ? 'Volver a entrar' : 'Entrar a la consulta'}</Button>
            <p className="text-xs text-slate-500">Al entrar, tu navegador pedirá permiso para usar la cámara y el micrófono. Esperarás en la sala de espera hasta que {g.professional} te admita. La sesión no se graba.</p>
          </div>}
          {g.state === 'TEMPRANO' && <div className="mt-5 flex flex-col items-center gap-2 text-slate-700"><CalendarClock className="size-8 text-slate-400" />
            <p>La sala se abre a las {new Intl.DateTimeFormat('es-MX', { timeZone: g.timezone, hour: '2-digit', minute: '2-digit' }).format(new Date(g.opensAt!))}. Deja esta página abierta: se habilitará sola.</p></div>}
          {g.state === 'TERMINADA' && <p className="mt-5 text-slate-700">Esta consulta ya terminó.</p>}
          {g.state === 'CANCELADA' && <p className="mt-5 text-slate-700">Esta cita fue cancelada o reprogramada. Comunícate con la clínica.</p>}
          <p className="mt-6 text-xs text-slate-400">Este enlace es personal; no lo compartas.</p>
        </>}
      </div>
    </main>
  );
}
