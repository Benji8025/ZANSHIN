/** @type {import('next').NextConfig} */
const API_URL = process.env.API_URL ?? 'http://localhost:4000';
// Dominio del servidor Jitsi propio: solo esas páginas pueden pedir cámara y micrófono, y solo para él.
const JITSI = process.env.JITSI_DOMAIN ? ` "https://${process.env.JITSI_DOMAIN}"` : '';

const nextConfig = {
  // La API se sirve bajo /api en el mismo origen: la cookie de sesión
  // (httpOnly, SameSite=Strict) viaja sin CORS ni configuraciones extra.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API_URL}/:path*` }];
  },
  transpilePackages: ['@clinica/permissions'],
  poweredByHeader: false,
  async headers() {
    const base = [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ];
    const av = `(self${JITSI})`;
    return [
      { source: '/((?!sala/|videollamada/).*)', headers: [...base, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }] },
      { source: '/(sala|videollamada)/:path*', headers: [...base,
        { key: 'Permissions-Policy', value: `camera=${av}, microphone=${av}, display-capture=${av}, fullscreen=${av}, geolocation=()` }] },
    ];
  },
};
export default nextConfig;
