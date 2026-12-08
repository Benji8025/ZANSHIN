/** Cliente de la API. Todas las rutas van a /api (mismo origen; la cookie viaja sola). */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public details?: { campo: string; mensaje: string }[]) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; query?: Query } = {}): Promise<T> {
  const qs = opts.query
    ? '?' + new URLSearchParams(Object.entries(opts.query).filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => [k, String(v)])).toString()
    : '';
  const res = await fetch(`/api${path}${qs}`, {
    method: opts.method ?? 'GET',
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) {
      window.dispatchEvent(new Event('sesion-expirada'));
    }
    const msg = Array.isArray(data?.message) ? data.message.join(', ') : data?.message ?? 'Error inesperado';
    throw new ApiError(msg, res.status, data?.code, data?.errors);
  }
  return data as T;
}

/** Texto legible de un error para mostrar al usuario. */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.details?.length) return `${e.message}: ${e.details.map((d) => `${d.campo ? d.campo + ' — ' : ''}${d.mensaje}`).join('; ')}`;
    return e.message;
  }
  return e instanceof Error ? e.message : 'Error inesperado';
}
