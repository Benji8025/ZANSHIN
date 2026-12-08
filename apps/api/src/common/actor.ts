import type { Role } from '@clinica/permissions';

/** Quién hace la petición. Lo adjunta SessionGuard a la request. */
export interface Actor {
  userId: string;
  clinicId: string;
  roles: Role[];
  sessionId: string;
  mfaVerified: boolean;
  mustChangePassword: boolean;
}

/** Datos de la petición que se propagan a la base de datos y a la bitácora. */
export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor?: Actor;
  }
}
