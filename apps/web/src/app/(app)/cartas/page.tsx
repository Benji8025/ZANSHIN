'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '@/lib/api';
import { useMe, isFrontDesk } from '@/lib/session';
import { LETTER_STATUS } from '@/lib/labels';
import { Alert, PageHeader, Spinner, cx } from '@/components/ui';
import { LetterList, type Letter } from '@/components/documents';

/** Bandeja de cartas: Recepción ve qué entregar; cada profesional, qué aprobar. */
export default function LettersPage() {
  const me = useMe();
  const frontDesk = isFrontDesk(me);
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>(frontDesk ? 'APROBADA' : 'SOLICITADA');
  const q = useQuery<Letter[]>({ queryKey: ['letters', status], queryFn: () => api('/letters', { query: { status: status === 'TODAS' ? undefined : status } }) });
  const counts = useQuery<Letter[]>({ queryKey: ['letters', 'TODAS'], queryFn: () => api('/letters') });
  const n = (s: string) => counts.data?.filter((l) => l.status === s && (s !== 'SOLICITADA' || frontDesk || l.firmanteId === me.id)).length ?? 0;
  const filters = ['SOLICITADA', 'APROBADA', 'ENTREGADA', 'TODAS'];
  return (
    <>
      <PageHeader title="Cartas" subtitle={frontDesk
        ? 'Constancias y cartas: el profesional las aprueba; aquí las imprimes o envías y registras la entrega.'
        : 'Cartas que te toca revisar y firmar, y las que solicitaste.'} />
      <div className="mb-4 flex flex-wrap gap-1">
        {filters.map((s) => (
          <button key={s} onClick={() => setStatus(s)}
            className={cx('rounded-full px-3 py-1 text-sm font-medium', status === s ? 'bg-teal-700 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50')}>
            {s === 'TODAS' ? 'Todas' : LETTER_STATUS[s].label}{s !== 'TODAS' && s !== 'ENTREGADA' && n(s) > 0 ? ` (${n(s)})` : ''}
          </button>
        ))}
      </div>
      {q.isLoading ? <Spinner /> : q.error ? <Alert>{errorText(q.error)}</Alert>
        : <LetterList letters={q.data ?? []} showPatient onChanged={() => qc.invalidateQueries({ queryKey: ['letters'] })} />}
    </>
  );
}
