'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { CircleAlert, CircleCheck, CircleX } from 'lucide-react';
import { Spinner } from '@/components/ui';

interface Verification {
  folio: string; emitida: string; status: 'EMITIDA' | 'CANCELADA'; medico: string; cedula: string;
  paciente: string; clinica: string; controlada: boolean;
}

/**
 * Página pública a la que lleva el QR de la receta. Sin sesión: muestra solo lo que
 * ya está impreso y no identifica al paciente (iniciales).
 */
export default function VerifyPage() {
  const { code } = useParams<{ code: string }>();
  const [state, setState] = useState<{ data?: Verification; error?: string } | null>(null);

  useEffect(() => {
    fetch(`/api/public/prescriptions/${encodeURIComponent(code)}`, { cache: 'no-store', credentials: 'omit' })
      .then(async (r) => {
        if (r.ok) return setState({ data: await r.json() });
        setState({ error: r.status === 429 ? 'Demasiadas consultas. Intenta de nuevo en un minuto.' : 'No existe una receta con este código.' });
      })
      .catch(() => setState({ error: 'No se pudo consultar. Revisa tu conexión.' }));
  }, [code]);

  const d = state?.data;
  const valid = d?.status === 'EMITIDA';
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <h1 className="mb-4 text-center text-sm font-semibold uppercase tracking-wide text-slate-500">Verificación de receta médica</h1>
        {!state && <Spinner label="Consultando…" />}
        {state?.error && (
          <div className="flex flex-col items-center gap-2 text-center">
            <CircleAlert className="size-10 text-amber-600" />
            <p className="font-medium text-slate-900">{state.error}</p>
            <p className="text-sm text-slate-500">Si la receta parece auténtica, comuníquese con la clínica que la emitió.</p>
          </div>
        )}
        {d && (
          <>
            <div className={`mb-5 flex flex-col items-center gap-2 rounded-lg p-4 text-center ${valid ? 'bg-emerald-50' : 'bg-red-50'}`}>
              {valid ? <CircleCheck className="size-10 text-emerald-700" /> : <CircleX className="size-10 text-red-700" />}
              <p className={`text-lg font-semibold ${valid ? 'text-emerald-800' : 'text-red-800'}`}>
                {valid ? 'Receta auténtica y vigente' : 'Receta CANCELADA: no debe surtirse'}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-slate-500">Folio</dt><dd className="font-mono font-semibold">{d.folio}</dd>
              <dt className="text-slate-500">Emitida</dt>
              <dd>{new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(d.emitida))}</dd>
              <dt className="text-slate-500">Médico</dt><dd>{d.medico}</dd>
              <dt className="text-slate-500">Cédula</dt><dd>{d.cedula}</dd>
              <dt className="text-slate-500">Paciente</dt><dd>{d.paciente}</dd>
              <dt className="text-slate-500">Clínica</dt><dd>{d.clinica}</dd>
            </dl>
            {d.controlada && <p className="mt-4 text-xs text-slate-600">Incluye psicotrópicos: compare los medicamentos con la receta física y aplique las reglas de surtido correspondientes.</p>}
            <p className="mt-4 text-xs text-slate-500">Los medicamentos y datos del paciente no se muestran aquí por confidencialidad.</p>
          </>
        )}
      </div>
    </main>
  );
}
