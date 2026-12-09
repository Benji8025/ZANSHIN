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
  'psychometrics:read': [D, P, M],
  'psychometrics:write': [P, M],              // las aplica un clínico del equipo actual; también redacta informes
  // Solicitar estudios y recetar es de psiquiatría (la base además exige ser del equipo tratante).
  'medical_studies:order': [M],
  'medical_studies:read': [D, P, M],
  'medical_studies:result': [D, P, M],        // el paciente suele traer el resultado a quien le toque
  'medical_studies:cancel': [D, M],           // solo quien lo solicitó o Dirección

  // Recetas y medicamentos activos (los medicamentos los lee todo el equipo con clinical_shared:read)
  'prescriptions:write': [M],
  'prescriptions:read': [D, M],
  'prescriptions:cancel': [D, M],             // quien la emitió o Dirección
  'medications:manage': [M],

  // Cartas (D3): cualquiera la solicita, solo el profesional firmante la aprueba, Recepción imprime/envía
  'letters:draft': [D, R, P, M],
  'letters:approve': [P, M],
  'letters:deliver': [D, R],

  // Consentimientos: los recaba Recepción o el equipo tratante; los revoca Recepción o Dirección
  'consents:read': [D, R, P, M],
  'consents:collect': [D, R, P, M],
  'consents:manage': [D, R],

  // Cobros y facturación
  'payments:manage': [D, R],
  'invoices:issue': [D, R],
  'invoices:global': [D, R],                  // Recepción prepara y registra la global; Dirección supervisa
  'finance:reports': [D],

  // Honorarios: Dirección define porcentajes y ve todo; cada profesional ve lo suyo
  'fees:manage': [D],
  'fees:read_own': [P, M],
  /** Derechos ARCO: Recepción registra solicitudes; Dirección responde y las hace efectivas. */
  'arco:register': [D, R],
  'arco:resolve': [D],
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

export * from './notes';
