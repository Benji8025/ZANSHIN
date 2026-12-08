'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { api } from '@/lib/api';
import { fullName } from '@/lib/labels';
import { Input, cx } from './ui';

export interface PatientOption { id: string; first_name: string; last_name: string; second_last_name?: string | null; phone?: string | null; es_menor?: boolean; acceso?: string }

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Buscador de pacientes por nombre, teléfono o CURP. */
export function PatientPicker({ value, onChange }: { value: PatientOption | null; onChange: (p: PatientOption | null) => void }) {
  const [q, setQ] = useState('');
  const term = useDebounced(q);
  const results = useQuery<{ items: PatientOption[] }>({
    queryKey: ['patients', 'picker', term],
    queryFn: () => api('/patients', { query: { q: term, limit: 8 } }),
    enabled: term.length >= 2 && !value,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-md border border-teal-200 bg-teal-50 px-3 py-2 text-sm">
        <span className="font-medium text-teal-900">{fullName(value)}{value.es_menor ? ' · menor' : ''}</span>
        <button type="button" className="text-xs text-teal-800 hover:underline" onClick={() => { onChange(null); setQ(''); }}>Cambiar</button>
      </div>
    );
  }
  const items = (results.data?.items ?? []).filter((p) => p.acceso !== 'SOLO_LECTURA');
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-400" />
      <Input className="pl-8" placeholder="Nombre, teléfono o CURP…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      {term.length >= 2 && (
        <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md border border-slate-200 bg-white shadow-lg">
          {results.isLoading && <li className="px-3 py-2 text-sm text-slate-500">Buscando…</li>}
          {!results.isLoading && !items.length && <li className="px-3 py-2 text-sm text-slate-500">Sin resultados</li>}
          {items.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onChange(p)}
                className={cx('flex w-full justify-between px-3 py-2 text-left text-sm hover:bg-slate-50')}>
                <span>{fullName(p)}</span><span className="text-xs text-slate-500">{p.phone ?? ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
