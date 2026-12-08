'use client';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { CalendarCheck, CalendarX, CircleAlert, MapPin, Video } from 'lucide-react';
import { Button, Spinner } from '@/components/ui';

interface View {
  clinic: string; professional: string; recipient: string; startsAt: string; timezone: string; modality: 'PRESENCIAL' | 'EN_LINEA';
  room: string | null; appointmentStatus: string; response: string; canConfirm: boolean; canCancel: boolean; video: boolean;
  deposit: { pct: number; amount: number; total: number; paid: number; instructions: string | null } | null;
  depositPolicy: { paid: number; noticeHours: number; late: boolean } | null;
  noticeHours: number | null;
}

const mxn = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const when = (iso: string, tz: string) => new Intl.DateTimeFormat('es-MX', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long',
  hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** Página pública del recordatorio: el paciente (o su tutor) confirma o avisa que no podrá asistir. Sin cuenta. */
export default function ConfirmPage() {
  const { token } = useParams<{ token: string }>();
  const [v, setV] = useState<View | { error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const call = useCallback(async (init?: RequestInit) => {
    try {
      const r = await fetch(`/api/public/reminders/${encodeURIComponent(token)}`, { cache: 'no-store', credentials: 'omit', ...init });
      const body = await r.json().catch(() => ({}));
      if (r.ok) return { ok: true as const, body: body as View };
      return { ok: false as const, error: r.status === 429 ? 'Demasiados intentos. Espera un minuto.' : body.message ?? 'El enlace no es válido.' };
    } catch { return { ok: false as const, error: 'No se pudo conectar. Revisa tu internet.' }; }
  }, [token]);

  useEffect(() => { call().then((r) => setV(r.ok ? r.body : { error: r.error })); }, [call]);

  const answer = async (a: 'CONFIRMAR' | 'CANCELAR') => {
    setBusy(true); setMsg(null);
    const r = await call({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answer: a }) });
    setBusy(false); setAskCancel(false);
    if (r.ok) setV(r.body); else setMsg(r.error);
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm">
        {!v && <Spinner label="Verificando tu enlace…" />}
        {v && 'error' in v && <><CircleAlert className="mx-auto mb-2 size-10 text-amber-600" /><p className="font-medium text-slate-900">{v.error}</p></>}
        {v && !('error' in v) && <>
          <p className="text-sm font-semibold uppercase tracking-wide text-teal-800">{v.clinic}</p>
          <h1 className="mt-1 text-lg font-semibold text-slate-900">{v.recipient ? `Hola, ${v.recipient}` : 'Recordatorio de cita'}</h1>
          <p className="mt-3 text-slate-700">Cita con <strong>{v.professional}</strong></p>
          <p className="text-slate-700 first-letter:uppercase">{when(v.startsAt, v.timezone)}</p>
          <p className="mt-1 inline-flex items-center gap-1 text-sm text-slate-600">
            {v.modality === 'EN_LINEA' ? <><Video className="size-4" />En línea</> : <><MapPin className="size-4" />Presencial{v.room ? ` · ${v.room}` : ''}</>}
          </p>

          <div className="mt-5" role="status">
            {v.appointmentStatus === 'CONFIRMADA' && <p className="inline-flex items-center gap-2 rounded-md bg-teal-50 px-3 py-2 font-medium text-teal-900">
              <CalendarCheck className="size-5" />Tu cita está confirmada. ¡Te esperamos!</p>}
            {v.appointmentStatus === 'CANCELO' && <p className="inline-flex items-center gap-2 rounded-md bg-slate-100 px-3 py-2 font-medium text-slate-800">
              <CalendarX className="size-5" />Cancelaste esta cita. La clínica se comunicará contigo para reagendar.</p>}
            {!['PROGRAMADA', 'CONFIRMADA', 'CANCELO'].includes(v.appointmentStatus) && !v.video &&
              <p className="text-slate-700">Esta cita ya no admite cambios desde aquí. Comunícate con la clínica.</p>}
          </div>

          {v.deposit && ['PROGRAMADA', 'CONFIRMADA'].includes(v.appointmentStatus) && (
            <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-left text-sm text-amber-950">
              <p className="font-medium">{v.appointmentStatus === 'CONFIRMADA' ? 'Para asegurar tu lugar' : 'Al confirmar'}, te pedimos un anticipo de {mxn(v.deposit.amount)}
                {' '}({v.deposit.paid > 0 ? `faltante del ${v.deposit.pct} %` : `${v.deposit.pct} % de la sesión`}).</p>
              {v.deposit.instructions
                ? <p className="mt-1 whitespace-pre-line">{v.deposit.instructions}</p>
                : <p className="mt-1">La clínica te indicará cómo pagarlo por transferencia o con tarjeta.</p>}
              {v.noticeHours != null && <p className="mt-2 text-xs">Si necesitas cancelar, avisa con al menos {v.noticeHours} h y el anticipo se abona a tu siguiente cita.
                Si no asistes o cancelas con menos tiempo, se aplica como multa.</p>}
            </div>
          )}

          {msg && <p className="mt-3 text-sm text-red-700" role="alert">{msg}</p>}

          {(v.canConfirm || v.canCancel) && !askCancel && <div className="mt-5 flex flex-col gap-2">
            {v.canConfirm && <Button disabled={busy} onClick={() => answer('CONFIRMAR')}><CalendarCheck className="size-4" />Confirmo mi asistencia</Button>}
            {v.canCancel && <Button variant="secondary" disabled={busy} onClick={() => setAskCancel(true)}><CalendarX className="size-4" />No podré asistir</Button>}
          </div>}
          {askCancel && <div className="mt-5 rounded-md border border-amber-200 bg-amber-50 p-3 text-left text-sm text-amber-900">
            <p>¿Seguro que quieres cancelar? El horario se liberará para otra persona.</p>
            {v.depositPolicy && <p className="mt-2 font-medium">{v.depositPolicy.late
              ? `Faltan menos de ${v.depositPolicy.noticeHours} h para tu cita: el anticipo de ${mxn(v.depositPolicy.paid)} se aplicará como multa.`
              : `Tu anticipo de ${mxn(v.depositPolicy.paid)} se abonará a tu siguiente cita.`}</p>}
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setAskCancel(false)}>Volver</Button>
              <Button variant="danger" disabled={busy} onClick={() => answer('CANCELAR')}>Sí, cancelar la cita</Button>
            </div>
          </div>}

          {v.video && <div className="mt-6 border-t border-slate-100 pt-4">
            <Link href={`/sala/${encodeURIComponent(token)}`} className="inline-flex items-center gap-2 font-medium text-teal-800 underline underline-offset-2">
              <Video className="size-4" />Ir a la sala de la consulta en línea</Link>
            <p className="mt-1 text-xs text-slate-500">La sala se abre 15 minutos antes de la cita.</p>
          </div>}
          <p className="mt-6 text-xs text-slate-400">Este enlace es personal; no lo compartas.</p>
        </>}
      </div>
    </main>
  );
}
