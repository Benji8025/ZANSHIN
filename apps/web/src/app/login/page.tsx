'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { ShieldCheck } from 'lucide-react';
import { api, errorText } from '@/lib/api';
import { useMeQuery } from '@/lib/session';
import { Alert, Button, Field, Input, Spinner } from '@/components/ui';

type Step = 'credenciales' | 'configurar_mfa' | 'verificar_mfa' | 'cambiar_contrasena';

/**
 * Inicio de sesión en pasos: contraseña → verificación en dos pasos
 * (configurarla la primera vez) → cambio de contraseña temporal.
 * El paso se deduce del estado de la sesión, así que recargar no rompe el flujo.
 */
export default function LoginPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMeQuery();
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (me.isLoading) return;
    if (!me.data) return setStep('credenciales');
    if (!me.data.mfa.verificadaEnEstaSesion) return setStep(me.data.mfa.activada ? 'verificar_mfa' : 'configurar_mfa');
    if (me.data.debeCambiarContrasena) return setStep('cambiar_contrasena');
    router.replace('/agenda');
  }, [me.isLoading, me.data, router]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-teal-50 to-slate-100 p-4">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-2 flex size-11 items-center justify-center rounded-full bg-teal-700 text-white"><ShieldCheck /></div>
          <h1 className="text-lg font-semibold">Zanshin</h1>
          <p className="text-sm text-slate-500">Gestión clínica</p>
        </div>
        {error && <div className="mb-4"><Alert>{error}</Alert></div>}
        {step === null && <Spinner />}
        {step === 'credenciales' && <Credentials busy={busy} onSubmit={(email, password) =>
          run(() => api('/auth/login', { method: 'POST', body: { email, password } }))} />}
        {step === 'configurar_mfa' && <SetupMfa busy={busy} onError={setError} onSubmit={(code) =>
          run(() => api('/auth/mfa/activate', { method: 'POST', body: { code } }))} />}
        {step === 'verificar_mfa' && <VerifyMfa busy={busy} onSubmit={(code) =>
          run(() => api('/auth/mfa/verify', { method: 'POST', body: { code } }))} />}
        {step === 'cambiar_contrasena' && <ChangePassword busy={busy} onSubmit={(currentPassword, newPassword) =>
          run(() => api('/auth/password', { method: 'POST', body: { currentPassword, newPassword } }))} />}
        {step && step !== 'credenciales' && (
          <button className="mt-4 w-full text-center text-xs text-slate-500 hover:underline"
            onClick={() => run(() => api('/auth/logout', { method: 'POST' }))}>Salir y usar otra cuenta</button>
        )}
      </div>
    </main>
  );
}

function Credentials({ busy, onSubmit }: { busy: boolean; onSubmit: (email: string, password: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(email, password); }}>
      <Field label="Correo"><Input type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Contraseña"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <Button className="w-full" loading={busy}>Entrar</Button>
    </form>
  );
}

function CodeForm({ busy, onSubmit, label = 'Verificar' }: { busy: boolean; onSubmit: (code: string) => void; label?: string }) {
  const [code, setCode] = useState('');
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); onSubmit(code); }}>
      <Field label="Código de 6 dígitos">
        <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus
          className="text-center text-lg tracking-[0.4em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Button className="w-full" loading={busy}>{label}</Button>
    </form>
  );
}

function VerifyMfa({ busy, onSubmit }: { busy: boolean; onSubmit: (code: string) => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">Escribe el código que muestra tu app de autenticación.</p>
      <CodeForm busy={busy} onSubmit={onSubmit} />
    </div>
  );
}

function SetupMfa({ busy, onSubmit, onError }: { busy: boolean; onSubmit: (code: string) => void; onError: (e: string) => void }) {
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const requested = useRef(false);
  useEffect(() => {
    if (requested.current) return; // cada llamada genera un secreto nuevo: pedirlo una sola vez
    requested.current = true;
    api<{ otpauthUrl: string; secreto: string }>('/auth/mfa/setup', { method: 'POST' })
      .then(async (r) => { setSecret(r.secreto); setQr(await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 })); })
      .catch((e) => onError(errorText(e)));
  }, [onError]);
  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-600">
        <p className="font-medium text-slate-800">Configura la verificación en dos pasos</p>
        <ol className="mt-1 list-decimal space-y-0.5 pl-5">
          <li>Instala Google Authenticator, Microsoft Authenticator o Authy en tu celular.</li>
          <li>Escanea este código QR.</li>
          <li>Escribe el código de 6 dígitos que aparece.</li>
        </ol>
      </div>
      {qr ? <img src={qr} alt="Código QR para la app de autenticación" className="mx-auto rounded border border-slate-200" /> : <Spinner />}
      {secret && <p className="break-all text-center font-mono text-xs text-slate-500">¿No puedes escanear? Clave: {secret}</p>}
      <CodeForm busy={busy} onSubmit={onSubmit} label="Activar" />
    </div>
  );
}

function ChangePassword({ busy, onSubmit }: { busy: boolean; onSubmit: (current: string, next: string) => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = confirm.length > 0 && next !== confirm;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!mismatch) onSubmit(current, next); }}>
      <p className="text-sm text-slate-600">Por seguridad, cambia la contraseña temporal que te dieron.</p>
      <Field label="Contraseña temporal"><Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
      <Field label="Nueva contraseña" hint="Mínimo 12 caracteres, con letras y números.">
        <Input type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
      </Field>
      <Field label="Repite la nueva contraseña"><Input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      {mismatch && <Alert tone="amber">Las contraseñas no coinciden.</Alert>}
      <Button className="w-full" loading={busy} disabled={mismatch}>Guardar y entrar</Button>
    </form>
  );
}
