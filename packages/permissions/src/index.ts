/**
 * Fuente única de verdad de permisos por rol.
 * La usan la API (PolicyGuard) y el frontend (para mostrar u ocultar UI).
 * El frontend solo OCULTA; la API y la base de datos (RLS) son las que PROTEGEN.
 *
 * Los permisos "_own" / "_assigned" significan que, además del rol, el
 * recurso debe pertenecer al usuario o a su equipo tratante: eso lo
 * comprueban los servicios y RLS, no esta matriz.
 */
export const ROLES = ['DIRECCION', 'RECEPCION', 'PSICOLOGIA', 'PSIQUIATRIA'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  DIRECCION: 'Dirección',
  RECEPCION: 'Recepción',
  PSICOLOGIA: 'Psicología',
  PSIQUIATRIA: 'Psiquiatría',
};

const D: Role = 'DIRECCION', R: Role = 'RECEPCION', P: Role = 'PSICOLOGIA', M: Role = 'PSIQUIATRIA';

export const PERMISSIONS = {
  // Administración
  'users:manage': [D],
  'settings:manage': [D],
  'catalogs:manage': [D],
  'templates:manage': [D],
  'audit:read': [D],
  'reports:global': [D],
  'staff:read': [D, R, P, M],

  // Pacientes (capa administrativa)
  'patients:read_all': [D, R],
  'patients:read_assigned': [P, M],
  'patients:create': [D, R],
  'patients:update_admin': [D, R],
  'patients:status_global': [D, R, P, M],    // P/M solo sus pacientes
  'assignments:manage': [D, R],
  'assignments:status_own': [P, M],

  // Agenda y recordatorios
  'agenda:read_all': [D, R],
  'agenda:manage_all': [D, R],
  'agenda:manage_own': [P, M],
  'reminders:manage': [D, R],
  'reminders:read_own': [P, M],
  'video:host': [D, P, M],

  // Capa clínica compartida (equipo tratante)
  'clinical_shared:read': [D, P, M],
  'clinical_shared:write': [D, P, M],

  // Notas detalladas
  'clinical_notes:write_own': [P, M],
  'clinical_notes:read_all': [D],
  'share:request': [P, M],                    // solicitar notas de otro, o proponer compartir las propias
  'share:approve': [D],

  // Evaluaciones y estudios (visibles para todo el equipo tratante)
  'psychometrics:write': [D, P, M],
  'medical_studies:order': [D, M],
  'medical_studies:read': [D, P, M],

  // Recetas
  'prescriptions:write': [D, M],
  'prescriptions:read': [D, M],

  // Cartas: el profesional aprueba, Recepción imprime/envía
  'letters:draft': [D, R, P, M],
  'letters:approve': [D, P, M],
  'letters:deliver': [D, R],

  // Consentimientos y documentos legales
  'consents:manage': [D, R],

  // Cobros y facturación
  'payments:manage': [D, R],
  'invoices:issue': [D, R],
  'finance:reports': [D],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(roles: readonly string[], permission: Permission): boolean {
  const allowed = PERMISSIONS[permission] as readonly string[];
  return roles.some((r) => allowed.includes(r));
}

export function permissionsFor(roles: readonly string[]): Permission[] {
  return (Object.keys(PERMISSIONS) as Permission[]).filter((p) => hasPermission(roles, p));
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}
