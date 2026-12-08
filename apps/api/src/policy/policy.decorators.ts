import { SetMetadata } from '@nestjs/common';
import type { Permission } from '@clinica/permissions';

export const PERMISSIONS_KEY = 'clinica:permissions';
export const PUBLIC_KEY = 'clinica:public';
export const ALLOW_PENDING_MFA_KEY = 'clinica:allow-pending-mfa';
export const ALLOW_PASSWORD_CHANGE_KEY = 'clinica:allow-password-change';

/** El actor necesita AL MENOS UNO de los permisos indicados. */
export const RequirePermissions = (...permissions: Permission[]) => SetMetadata(PERMISSIONS_KEY, permissions);
/** Ruta sin sesión (login, health). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Ruta accesible con sesión aún sin MFA verificada (enrolar/verificar MFA). */
export const AllowPendingMfa = () => SetMetadata(ALLOW_PENDING_MFA_KEY, true);
/** Ruta accesible aunque el usuario deba cambiar su contraseña temporal. */
export const AllowPendingPasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE_KEY, true);
