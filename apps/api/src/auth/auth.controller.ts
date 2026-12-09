import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { AuthService, SessionResult } from './auth.service';
import { sessionCookieName } from './session.guard';
import { AllowPendingMfa, AllowPendingPasswordChange, Public } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { APP_CONFIG, AppConfig } from '../config';

const loginSchema = z.object({ email: z.email().max(200), password: z.string().min(1).max(200) });
const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/, 'El código tiene 6 dígitos') });
export const passwordRule = z.string()
  .min(12, 'Mínimo 12 caracteres')
  .max(200)
  .regex(/[a-zA-Z]/, 'Debe incluir letras')
  .regex(/[0-9]/, 'Debe incluir números');
const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordRule });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private setCookie(res: FastifyReply, s: SessionResult) {
    res.setCookie(sessionCookieName(this.config.COOKIE_SECURE), s.token, {
      httpOnly: true, secure: this.config.COOKIE_SECURE, sameSite: 'strict', path: '/', expires: s.expiresAt,
    });
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Meta() meta: RequestMeta,
              @Res({ passthrough: true }) res: FastifyReply) {
    const r = await this.auth.login(body.email, body.password, meta);
    this.setCookie(res, r);
    return { siguientePaso: r.mfaEnrolled ? 'VERIFICAR_MFA' : 'CONFIGURAR_MFA' };
  }

  @AllowPendingMfa()
  @Post('mfa/setup')
  @HttpCode(200)
  mfaSetup(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta) {
    return this.auth.mfaSetup(actor, meta);
  }

  @AllowPendingMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/activate')
  @HttpCode(200)
  async mfaActivate(@CurrentActor() actor: Actor, @Body(new ZodPipe(codeSchema)) b: { code: string },
                    @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: FastifyReply) {
    this.setCookie(res, await this.auth.mfaActivate(actor, b.code, meta));
    return { ok: true, debeCambiarContrasena: actor.mustChangePassword };
  }

  @AllowPendingMfa()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/verify')
  @HttpCode(200)
  async mfaVerify(@CurrentActor() actor: Actor, @Body(new ZodPipe(codeSchema)) b: { code: string },
                  @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: FastifyReply) {
    this.setCookie(res, await this.auth.mfaVerify(actor, b.code, meta));
    return { ok: true, debeCambiarContrasena: actor.mustChangePassword };
  }

  @AllowPendingPasswordChange()
  @Post('password')
  @HttpCode(200)
  async changePassword(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta,
                       @Body(new ZodPipe(changePasswordSchema)) b: z.infer<typeof changePasswordSchema>) {
    await this.auth.changePassword(actor, b.currentPassword, b.newPassword, meta);
    return { ok: true };
  }

  @AllowPendingMfa()
  @Get('me')
  me(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta) {
    return this.auth.me(actor, meta);
  }

  @AllowPendingMfa()
  @Post('logout')
  @HttpCode(200)
  async logout(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: FastifyReply) {
    await this.auth.logout(actor, meta);
    res.clearCookie(sessionCookieName(this.config.COOKIE_SECURE), { path: '/', secure: this.config.COOKIE_SECURE });
    return { ok: true };
  }

  @Get('sessions')
  sessions(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta) {
    return this.auth.listSessions(actor, meta);
  }

  @Delete('sessions/:id')
  async revoke(@CurrentActor() actor: Actor, @Param('id', new ParseUUIDPipe()) id: string, @Meta() meta: RequestMeta) {
    await this.auth.revokeOwnSession(actor, id, meta);
    return { ok: true };
  }
}
