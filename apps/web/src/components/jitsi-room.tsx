'use client';
import { useEffect, useRef, useState } from 'react';
import { Alert, Spinner } from './ui';

declare global {
  interface Window { JitsiMeetExternalAPI?: new (domain: string, opts: Record<string, unknown>) => JitsiApi }
}
interface JitsiApi { addListener(ev: string, fn: (...a: unknown[]) => void): void; executeCommand(cmd: string, ...a: unknown[]): void; dispose(): void }

const loaded = new Map<string, Promise<void>>();
function loadScript(domain: string) {
  if (!loaded.has(domain)) {
    loaded.set(domain, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://${domain}/external_api.js`;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { loaded.delete(domain); reject(new Error('No se pudo cargar la videollamada')); };
      document.head.appendChild(s);
    }));
  }
  return loaded.get(domain)!;
}

/**
 * Sala de Jitsi incrustada. El moderador (profesional) activa la sala de espera al entrar:
 * el paciente espera hasta que lo admita. No hay grabación ni transmisión.
 */
export function JitsiRoom({ domain, room, jwt, displayName, moderator, onLeave }:
  { domain: string; room: string; jwt: string; displayName: string; moderator: boolean; onLeave?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let api: JitsiApi | null = null;
    let cancelled = false;
    loadScript(domain).then(() => {
      if (cancelled || !ref.current || !window.JitsiMeetExternalAPI) return;
      api = new window.JitsiMeetExternalAPI(domain, {
        roomName: room, jwt, parentNode: ref.current, width: '100%', height: '100%', lang: 'es',
        userInfo: { displayName },
        configOverwrite: {
          prejoinConfig: { enabled: true }, disableDeepLinking: true, startWithAudioMuted: false, startWithVideoMuted: false,
          fileRecordingsEnabled: false, liveStreamingEnabled: false, transcription: { enabled: false }, enableClosePage: false,
          disableInviteFunctions: true, hideConferenceSubject: true, subject: ' ',
        },
        interfaceConfigOverwrite: { SHOW_JITSI_WATERMARK: false, SHOW_WATERMARK_FOR_GUESTS: false, MOBILE_APP_PROMO: false },
      });
      setReady(true);
      api.addListener('videoConferenceJoined', () => {
        if (moderator) api?.executeCommand('toggleLobby', true);
      });
      api.addListener('readyToClose', () => onLeave?.());
    }).catch((e) => setError(e.message));
    return () => { cancelled = true; api?.dispose(); };
  }, [domain, room, jwt, displayName, moderator, onLeave]);
  return (
    <div className="relative h-full w-full bg-slate-900">
      {error && <div className="absolute inset-x-4 top-4 z-10"><Alert>{error}. Revisa tu conexión o intenta desde otro navegador.</Alert></div>}
      {!ready && !error && <div className="absolute inset-0 flex items-center justify-center text-slate-300"><Spinner label="Conectando con la sala…" /></div>}
      <div ref={ref} className="h-full w-full" />
    </div>
  );
}
