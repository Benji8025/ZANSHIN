import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
// Dominio del servidor Jitsi propio: solo esas páginas pueden pedir cámara y micrófono, y solo para él.
const JITSI = process.env.JITSI_DOMAIN ? ` "https://${process.env.JITSI_DOMAIN}"` : '';
const JITSI_SRC = process.env.JITSI_DOMAIN ? ` https://${process.env.JITSI_DOMAIN}` : '';

// Política de contenido: solo recursos propios; Jitsi únicamente en las páginas de videollamada.
// 'unsafe-inline' en scripts lo exige el arranque de Next sin nonces; aun así se bloquean scripts
// externos, envío de datos a otros dominios, marcos y formularios hacia fuera.
const csp = (jitsi) => [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}${jitsi}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",   // íconos de FullCalendar incrustados
  "connect-src 'self'",
  `frame-src ${jitsi ? jitsi.trim() : "'none'"}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

const nextConfig = {
  // La API se sirve bajo /api en el mismo origen: la cookie de sesión
  // (httpOnly, SameSite=Strict) viaja sin CORS ni configuraciones extra.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
  transpilePackages: ['@clinica/permissions'],
  // Imagen de producción: servidor autónomo con solo lo necesario (ver deploy/Dockerfile).
  ...(process.env.NEXT_OUTPUT === 'standalone'
    ? { output: 'standalone', outputFileTracingRoot: path.join(path.dirname(fileURLToPath(import.meta.url)), '../..') } : {}),
  poweredByHeader: false,
  async headers() {
    const base = [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ];
    const av = `(self${JITSI})`;
    return [
      { source: '/((?!sala/|videollamada/).*)', headers: [...base, { key: 'Content-Security-Policy', value: csp('') },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }] },
      { source: '/(sala|videollamada)/:path*', headers: [...base, { key: 'Content-Security-Policy', value: csp(JITSI_SRC) },
        { key: 'Permissions-Policy', value: `camera=${av}, microphone=${av}, display-capture=${av}, fullscreen=${av}, geolocation=()` }] },
    ];
  },
};
export default nextConfig;
