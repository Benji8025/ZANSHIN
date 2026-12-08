import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission, Permission } from '@clinica/permissions';
import type { FastifyRequest } from 'fastify';
import { PERMISSIONS_KEY, PUBLIC_KEY } from './policy.decorators';

/**
 * Segundo guard global: comprueba permisos por rol. Las reglas por recurso
 * (paciente asignado, autor de la nota, concesión vigente) las aplican los
 * servicios y RLS.
 */
@Injectable()
export class PolicyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, targets);
    if (!required?.length) return true; // basta con sesión válida
    const actor = ctx.switchToHttp().getRequest<FastifyRequest>().actor;
    if (actor && required.some((p) => hasPermission(actor.roles, p))) return true;
    throw new ForbiddenException('No tienes permiso para esta acción');
  }
}
