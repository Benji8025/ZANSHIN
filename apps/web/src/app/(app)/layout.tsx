'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, BellRing, CalendarDays, FileSignature, HandCoins, LogOut, Menu, ScrollText, Settings, Share2, ShieldCheck, Users, UserRound, Wallet } from 'lucide-react';
import type { Permission } from '@clinica/permissions';
import { api } from '@/lib/api';
import { SessionProvider, useMeQuery } from '@/lib/session';
import { ROLE } from '@/lib/labels';
import { Spinner, cx } from '@/components/ui';
import { NotificationsBell } from '@/components/notifications-bell';

const NAV: { href: string; label: string; icon: typeof CalendarDays; perms: Permission[] }[] = [
  { href: '/agenda', label: 'Agenda', icon: CalendarDays, perms: ['agenda:read_all', 'agenda:manage_own'] },
  { href: '/pacientes', label: 'Pacientes', icon: UserRound, perms: ['patients:read_all', 'patients:read_assigned'] },
  { href: '/compartir', label: 'Compartir notas', icon: Share2, perms: ['share:request', 'share:approve'] },
  { href: '/cartas', label: 'Cartas', icon: FileSignature, perms: ['letters:draft', 'letters:approve', 'letters:deliver'] },
  { href: '/caja', label: 'Caja', icon: Wallet, perms: ['payments:manage'] },
  { href: '/tableros', label: 'Tableros', icon: BarChart3, perms: ['finance:reports'] },
  { href: '/honorarios', label: 'Honorarios', icon: HandCoins, perms: ['fees:manage', 'fees:read_own'] },
  { href: '/recordatorios', label: 'Recordatorios', icon: BellRing, perms: ['reminders:manage'] },
  { href: '/arco', label: 'Derechos ARCO', icon: ShieldCheck, perms: ['arco:register'] },
  { href: '/usuarios', label: 'Usuarios', icon: Users, perms: ['users:manage'] },
  { href: '/configuracion', label: 'Configuración', icon: Settings, perms: ['catalogs:manage', 'agenda:manage_all', 'agenda:manage_own'] },
  { href: '/bitacora', label: 'Bitácora', icon: ScrollText, perms: ['audit:read'] },
];

/** Marco de las pantallas con sesión: valida la sesión y arma el menú según los permisos. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const me = useMeQuery();
  const [menuOpen, setMenuOpen] = useState(false);

  const ready = me.data && me.data.mfa.verificadaEnEstaSesion && !me.data.debeCambiarContrasena;
  useEffect(() => {
    if (!me.isLoading && !ready) router.replace('/login');
  }, [me.isLoading, ready, router]);

  useEffect(() => {
    const expired = () => { qc.clear(); router.replace('/login'); };
    window.addEventListener('sesion-expirada', expired);
    return () => window.removeEventListener('sesion-expirada', expired);
  }, [qc, router]);

  useEffect(() => setMenuOpen(false), [pathname]);

  if (!ready) return <Spinner label="Verificando sesión…" />;
  const data = me.data!;
  const items = NAV.filter((n) => n.perms.some((p) => data.permisos.includes(p)));

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    qc.clear();
    router.replace('/login');
  }

  return (
    <SessionProvider value={data}>
      <div className="min-h-screen lg:flex">
        <aside className={cx('fixed inset-y-0 left-0 z-40 w-60 flex-col border-r border-slate-200 bg-white lg:static lg:flex',
          menuOpen ? 'flex' : 'hidden')}>
          <div className="flex items-start justify-between gap-2 border-b border-slate-100 px-5 py-4">
            <div className="min-w-0">
              <p className="text-base font-semibold text-teal-800">Zanshin</p>
              <p className="truncate text-xs text-slate-500">{data.clinica}</p>
            </div>
            <NotificationsBell />
          </div>
          <nav className="flex-1 space-y-0.5 p-3">
            {items.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href}
                className={cx('flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium',
                  pathname.startsWith(href) ? 'bg-teal-50 text-teal-800' : 'text-slate-600 hover:bg-slate-50')}>
                <Icon className="size-4" aria-hidden />{label}
              </Link>
            ))}
          </nav>
          <div className="border-t border-slate-100 p-3">
            <p className="truncate px-2 text-sm font-medium text-slate-800">{data.perfilProfesional?.nombreVisible ?? data.nombre}</p>
            <p className="px-2 text-xs text-slate-500">{data.roles.map((r) => ROLE[r]).join(' · ')}</p>
            <button onClick={logout} className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-50">
              <LogOut className="size-4" />Cerrar sesión
            </button>
          </div>
        </aside>
        {menuOpen && <div className="fixed inset-0 z-30 bg-slate-900/30 lg:hidden" onClick={() => setMenuOpen(false)} />}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-2 lg:hidden">
            <button onClick={() => setMenuOpen(true)} className="rounded p-1.5 hover:bg-slate-100" aria-label="Abrir menú"><Menu className="size-5" /></button>
            <span className="font-semibold text-teal-800">Zanshin</span>
            <div className="ml-auto"><NotificationsBell align="right" /></div>
          </div>
          <main className="mx-auto max-w-7xl p-4 sm:p-6">{children}</main>
        </div>
      </div>
    </SessionProvider>
  );
}
