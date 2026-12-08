import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service';
import { metaOf } from '../common/request-meta';
import { ALLOW_PASSWORD_CHANGE_KEY, ALLOW_PENDING_MFA_KEY, PUBLIC_KEY } from '../policy/policy.decorators';

export const SESSION_COOKIE = 'clinica_sid';

/**
 * Primer guard global. Toda ruta requiere sesión salvo @Public().
 * Además exige MFA verificada y contraseña definitiva, salvo en las rutas
 * marcadas para completar esos pasos.
 */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = ctx.switchToHttp().getRequest<FastifyRequest>();
    const token = req.cookies?.[SESSION_COOKIE];
    const actor = token ? await this.auth.resolveSession(token, metaOf(req)) : null;
    if (!actor) throw new UnauthorizedException({ message: 'Sesión no válida o expirada', code: 'NO_SESSION' });
    req.actor = actor;

    if (!actor.mfaVerified && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_MFA_KEY, targets)) {
      throw new ForbiddenException({ message: 'Completa la verificación en dos pasos', code: 'MFA_REQUIRED' });
    }
    if (actor.mustChangePassword
        && !this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_KEY, targets)
        && !this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_MFA_KEY, targets)) {
      throw new ForbiddenException({ message: 'Debes cambiar tu contraseña temporal', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    return true;
  }
}
