'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { CircleAlert, CircleCheck, CircleX } from 'lucide-react';
import { Spinner } from '@/components/ui';

interface Verification { folio: string; titulo: string; emitida: string; status: string; firmante: string; cedula: string; paciente: string; clinica: string }

/** Página pública a la que lleva el QR de una carta. Sin sesión; el paciente aparece solo con iniciales. */
export default function VerifyLetterPage() {
  const { code } = useParams<{ code: string }>();
  const [state, setState] = useState<{ data?: Verification; error?: string } | null>(null);
  useEffect(() => {
    fetch(`/api/public/letters/${encodeURIComponent(code)}`, { cache: 'no-store', credentials: 'omit' })
      .then(async (r) => {
        if (r.ok) return setState({ data: await r.json() });
        setState({ error: r.status === 429 ? 'Demasiadas consultas. Intenta de nuevo en un minuto.' : 'No existe una carta con este código.' });
      })
      .catch(() => setState({ error: 'No se pudo consultar. Revisa tu conexión.' }));
  }, [code]);
  const d = state?.data;
  const valid = d && d.status !== 'CANCELADA';
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-4 text-center text-sm font-semibold uppercase tracking-wide text-slate-500">Verificación de carta</h1>
        {!state && <Spinner label="Consultando…" />}
        {state?.error && (
          <div className="flex flex-col items-center gap-2 text-center">
            <CircleAlert className="size-10 text-amber-600" />
            <p className="font-medium text-slate-900">{state.error}</p>
            <p className="text-sm text-slate-500">Si el documento parece auténtico, comuníquese con la clínica que lo emitió.</p>
          </div>
        )}
        {d && (
          <>
            <div className={`mb-5 flex flex-col items-center gap-2 rounded-lg p-4 text-center ${valid ? 'bg-emerald-50' : 'bg-red-50'}`}>
              {valid ? <CircleCheck className="size-10 text-emerald-700" /> : <CircleX className="size-10 text-red-700" />}
              <p className={`text-lg font-semibold ${valid ? 'text-emerald-800' : 'text-red-800'}`}>
                {valid ? 'Carta auténtica y vigente' : 'Carta CANCELADA: no es válida'}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-slate-500">Folio</dt><dd className="font-mono font-semibold">{d.folio}</dd>
              <dt className="text-slate-500">Documento</dt><dd>{d.titulo}</dd>
              <dt className="text-slate-500">Emitida</dt>
              <dd>{new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(d.emitida))}</dd>
              <dt className="text-slate-500">Firma</dt><dd>{d.firmante}</dd>
              <dt className="text-slate-500">Cédula</dt><dd>{d.cedula}</dd>
              <dt className="text-slate-500">Paciente</dt><dd>{d.paciente}</dd>
              <dt className="text-slate-500">Clínica</dt><dd>{d.clinica}</dd>
            </dl>
            <p className="mt-4 text-xs text-slate-500">El contenido de la carta no se muestra aquí por confidencialidad: compárelo con el documento impreso.</p>
          </>
        )}
      </div>
    </main>
  );
}
