'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/labels';
import { cx } from '@/components/ui';

interface Notice { id: string; kind: string; title: string; body: string | null; link: string | null; created_at: string; read_at: string | null }

/** Campana de avisos (solicitudes y aprobaciones de notas). Se consulta cada minuto. */
export function NotificationsBell({ align = 'left' }: { align?: 'left' | 'right' }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const count = useQuery<{ sinLeer: number }>({ queryKey: ['notifications-count'], queryFn: () => api('/notifications/unread-count'), refetchInterval: 60_000 });
  const list = useQuery<Notice[]>({ queryKey: ['notifications'], queryFn: () => api('/notifications'), enabled: open });
  const unread = count.data?.sinLeer ?? 0;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const refresh = () => { qc.invalidateQueries({ queryKey: ['notifications-count'] }); qc.invalidateQueries({ queryKey: ['notifications'] }); };
  async function go(n: Notice) {
    if (!n.read_at) await api(`/notifications/${n.id}/read`, { method: 'POST' }).catch(() => undefined);
    refresh(); setOpen(false);
    if (n.link) router.push(n.link);
  }
  async function readAll() { await api('/notifications/read-all', { method: 'POST' }).catch(() => undefined); refresh(); }

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} aria-label={unread ? `Avisos: ${unread} sin leer` : 'Avisos'}
        className="relative rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800">
        <Bell className="size-5" />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className={cx('absolute z-50 mt-2 w-80', align === 'left' ? 'left-0' : 'right-0', 'rounded-lg border border-slate-200 bg-white shadow-lg')}>
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold">Avisos</span>
            {unread > 0 && <button onClick={readAll} className="text-xs text-teal-800 hover:underline">Marcar todo como leído</button>}
          </div>
          <ul className="max-h-96 overflow-auto">
            {list.isLoading && <li className="px-3 py-4 text-sm text-slate-500">Cargando…</li>}
            {list.data && !list.data.length && <li className="px-3 py-4 text-sm text-slate-500">Sin avisos.</li>}
            {list.data?.map((n) => (
              <li key={n.id}>
                <button onClick={() => go(n)} className={cx('block w-full px-3 py-2 text-left hover:bg-slate-50', !n.read_at && 'bg-teal-50/60')}>
                  <p className={cx('text-sm', !n.read_at && 'font-medium')}>{n.title}</p>
                  {n.body && <p className="text-xs text-slate-600">{n.body}</p>}
                  <p className="mt-0.5 text-[11px] text-slate-400">{fmtDateTime(n.created_at)}</p>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
