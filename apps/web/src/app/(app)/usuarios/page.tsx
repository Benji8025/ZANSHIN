'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus, ShieldOff } from 'lucide-react';
import { ROLES, type Role } from '@clinica/permissions';
import { api, errorText } from '@/lib/api';
import { useMe } from '@/lib/session';
import { DISCIPLINE, ROLE } from '@/lib/labels';
import { Alert, Badge, Button, Checkbox, Field, Input, Modal, PageHeader, Spinner, Table } from '@/components/ui';

interface User {
  id: string; email: string; full_name: string; phone: string | null; status: 'ACTIVO' | 'INACTIVO'; roles: Role[];
  perfil: { discipline: string; display_name: string; professional_license: string | null; specialty: string | null;
    specialty_license: string | null; institution: string | null; calendar_color: string } | null;
  mfa_enabled: boolean; locked_until: string | null;
}

export default function UsersPage() {
  const qc = useQueryClient();
  const me = useMe();
  const users = useQuery<User[]>({ queryKey: ['users'], queryFn: () => api('/users') });
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [secret, setSecret] = useState<{ email: string; password: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['users'] }); qc.invalidateQueries({ queryKey: ['staff'] }); };

  async function action(u: User, path: string, confirmText: string) {
    if (!confirm(confirmText)) return;
    setError(null);
    try {
      const r = await api<{ contrasenaTemporal?: string }>(`/users/${u.id}/${path}`, { method: 'POST' });
      if (r.contrasenaTemporal) setSecret({ email: u.email, password: r.contrasenaTemporal });
      refresh();
    } catch (e) { setError(errorText(e)); }
  }

  return (
    <>
      <PageHeader title="Usuarios" subtitle="Personal con acceso al sistema"
        actions={<Button onClick={() => setEditing('new')}><Plus className="size-4" />Nuevo usuario</Button>} />
      {error && <div className="mb-3"><Alert>{error}</Alert></div>}
      {users.isLoading ? <Spinner /> : (
        <div className="rounded-lg border border-slate-200 bg-white shadow-xs">
          <Table head={['Nombre', 'Roles', 'Cédula', 'Seguridad', 'Status', '']}>
            {users.data?.map((u) => (
              <tr key={u.id} className={u.status === 'INACTIVO' ? 'opacity-60' : ''}>
                <td className="px-3 py-2">
                  <p className="font-medium">{u.perfil?.display_name ?? u.full_name}</p>
                  <p className="text-xs text-slate-500">{u.email}</p>
                </td>
                <td className="px-3 py-2"><div className="flex flex-wrap gap-1">{u.roles.map((r) => <Badge key={r}>{ROLE[r]}</Badge>)}</div></td>
                <td className="px-3 py-2 text-slate-600">{u.perfil?.professional_license ?? '—'}</td>
                <td className="px-3 py-2">
                  {u.locked_until && new Date(u.locked_until) > new Date() ? <Badge tone="red">Bloqueado</Badge>
                    : u.mfa_enabled ? <Badge tone="green">2 pasos activo</Badge> : <Badge tone="amber">Sin 2 pasos aún</Badge>}
                </td>
                <td className="px-3 py-2"><Badge tone={u.status === 'ACTIVO' ? 'green' : 'slate'}>{u.status === 'ACTIVO' ? 'Activo' : 'Inactivo'}</Badge></td>
                <td className="px-3 py-2">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(u)}>Editar</Button>
                    {u.id !== me.id && <>
                      <Button size="sm" variant="ghost" title="Nueva contraseña temporal"
                        onClick={() => action(u, 'reset-password', `¿Generar una contraseña temporal para ${u.full_name}? Se cerrarán sus sesiones.`)}><KeyRound className="size-4" /></Button>
                      <Button size="sm" variant="ghost" title="Restablecer verificación en dos pasos"
                        onClick={() => action(u, 'reset-mfa', `¿Restablecer la verificación en dos pasos de ${u.full_name}? Deberá configurarla de nuevo.`)}><ShieldOff className="size-4" /></Button>
                    </>}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </div>
      )}
      {editing && <UserModal user={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
        onSaved={(temp, email) => { refresh(); if (temp) setSecret({ email, password: temp }); }} />}
      {secret && (
        <Modal open onClose={() => setSecret(null)} title="Contraseña temporal" footer={<Button onClick={() => setSecret(null)}>Listo</Button>}>
          <p className="text-sm text-slate-600">Entrégala en persona a <b>{secret.email}</b>. Solo se muestra esta vez; al entrar deberá configurar la verificación en dos pasos y cambiarla.</p>
          <p className="rounded-md bg-slate-100 p-3 text-center font-mono text-lg tracking-wide select-all">{secret.password}</p>
        </Modal>
      )}
    </>
  );
}

function UserModal({ user, onClose, onSaved }: { user: User | null; onClose: () => void; onSaved: (temp: string | null, email: string) => void }) {
  const me = useMe();
  const [email, setEmail] = useState(user?.email ?? '');
  const [fullName, setFullName] = useState(user?.full_name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [roles, setRoles] = useState<Role[]>(user?.roles ?? []);
  const [active, setActive] = useState(user?.status !== 'INACTIVO');
  const [profile, setProfile] = useState({
    displayName: user?.perfil?.display_name ?? '', professionalLicense: user?.perfil?.professional_license ?? '',
    specialty: user?.perfil?.specialty ?? '', specialtyLicense: user?.perfil?.specialty_license ?? '',
    institution: user?.perfil?.institution ?? '', calendarColor: user?.perfil?.calendar_color ?? '#0f766e',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clinical = roles.find((r) => r === 'PSICOLOGIA' || r === 'PSIQUIATRIA');
  const toggle = (r: Role, on: boolean) => setRoles(on ? [...roles, r] : roles.filter((x) => x !== r));

  async function save() {
    setBusy(true); setError(null);
    const professionalProfile = clinical ? {
      discipline: clinical, displayName: profile.displayName || fullName,
      professionalLicense: profile.professionalLicense || undefined, specialty: profile.specialty || undefined,
      specialtyLicense: profile.specialtyLicense || undefined, institution: profile.institution || undefined,
      calendarColor: profile.calendarColor,
    } : undefined;
    try {
      if (user) {
        await api(`/users/${user.id}`, { method: 'PATCH', body: { fullName, phone: phone || null, roles,
          status: active ? 'ACTIVO' : 'INACTIVO', professionalProfile } });
        onSaved(null, email);
      } else {
        const r = await api<{ contrasenaTemporal: string }>('/users', { method: 'POST', body: { email, fullName, phone: phone || undefined, roles, professionalProfile } });
        onSaved(r.contrasenaTemporal, email);
      }
      onClose();
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }

  return (
    <Modal open onClose={onClose} title={user ? 'Editar usuario' : 'Nuevo usuario'} wide
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={busy} disabled={!roles.length} onClick={save}>Guardar</Button></>}>
      {error && <Alert>{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Nombre completo"><Input value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label="Correo"><Input type="email" value={email} disabled={!!user} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Teléfono"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
      </div>
      <div>
        <p className="mb-1.5 text-sm font-medium text-slate-700">Roles</p>
        <div className="flex flex-wrap gap-4">
          {ROLES.map((r) => (
            <Checkbox key={r} label={ROLE[r]} checked={roles.includes(r)}
              onChange={(on) => {
                if (on && (r === 'PSICOLOGIA' || r === 'PSIQUIATRIA')) setRoles([...roles.filter((x) => x !== 'PSICOLOGIA' && x !== 'PSIQUIATRIA'), r]);
                else toggle(r, on);
              }} />
          ))}
        </div>
        {user?.id === me.id && <p className="mt-1 text-xs text-slate-500">No puedes quitarte el rol de Dirección ni desactivarte.</p>}
      </div>
      {clinical && (
        <div className="space-y-3 rounded-md border border-slate-200 p-3">
          <p className="text-sm font-semibold">Perfil profesional · {DISCIPLINE[clinical]}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Nombre para agenda y documentos"><Input placeholder={clinical === 'PSIQUIATRIA' ? 'Dr. / Dra. …' : 'Psic. …'}
              value={profile.displayName} onChange={(e) => setProfile({ ...profile, displayName: e.target.value })} /></Field>
            <Field label="Cédula profesional"><Input value={profile.professionalLicense} onChange={(e) => setProfile({ ...profile, professionalLicense: e.target.value })} /></Field>
            <Field label="Institución que expidió el título"><Input value={profile.institution} onChange={(e) => setProfile({ ...profile, institution: e.target.value })} /></Field>
            <Field label="Especialidad"><Input value={profile.specialty} onChange={(e) => setProfile({ ...profile, specialty: e.target.value })} /></Field>
            <Field label="Cédula de especialidad"><Input value={profile.specialtyLicense} onChange={(e) => setProfile({ ...profile, specialtyLicense: e.target.value })} /></Field>
            <Field label="Color en la agenda"><Input type="color" className="h-9 p-1" value={profile.calendarColor} onChange={(e) => setProfile({ ...profile, calendarColor: e.target.value })} /></Field>
          </div>
        </div>
      )}
      {user && user.id !== me.id && <Checkbox label="Usuario activo (al desactivarlo se cierran sus sesiones)" checked={active} onChange={setActive} />}
      {!user && <Alert tone="blue">Se generará una contraseña temporal. En su primer ingreso deberá configurar la verificación en dos pasos y cambiarla.</Alert>}
    </Modal>
  );
}

