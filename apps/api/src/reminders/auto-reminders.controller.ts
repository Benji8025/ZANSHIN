import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AutoRemindersService } from './auto-reminders.service';
import { Public, RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const token = new ZodPipe(z.string().regex(/^[A-Za-z0-9_-]{30,64}$/, 'Enlace inválido'));
const answerSchema = z.object({ answer: z.enum(['CONFIRMAR', 'CANCELAR']) });
const settingsSchema = z.object({ enabled: z.boolean(), hoursBefore: z.coerce.number().int().min(2).max(72) });

/** Recordatorios automáticos (Fase 5c): configuración, respuesta del paciente y webhook de WhatsApp. */
@Controller()
export class AutoRemindersController {
  constructor(private readonly auto: AutoRemindersService) {}

  @Get('reminders/settings')
  @RequirePermissions('reminders:manage')
  settings(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.auto.settings(a, m); }

  @Put('reminders/settings')
  @RequirePermissions('settings:manage')
  updateSettings(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(settingsSchema)) b: z.infer<typeof settingsSchema>) {
    return this.auto.updateSettings(a, b, m);
  }

  /** Para pruebas y para «enviar ahora» desde la pantalla de Dirección. */
  @Post('reminders/run')
  @HttpCode(200)
  @RequirePermissions('settings:manage')
  run() { return this.auto.tick(); }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('public/reminders/:token')
  view(@Meta() m: RequestMeta, @Param('token', token) t: string) { return this.auto.publicView(t, m); }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('public/reminders/:token')
  @HttpCode(200)
  answer(@Meta() m: RequestMeta, @Param('token', token) t: string, @Body(new ZodPipe(answerSchema)) b: z.infer<typeof answerSchema>) {
    return this.auto.respondPublic(t, b.answer, m);
  }

  @Public()
  @Get('webhooks/whatsapp')
  verify(@Query('hub.mode') mode?: string, @Query('hub.verify_token') vt?: string, @Query('hub.challenge') ch?: string) {
    return this.auto.verifyWebhook(mode, vt, ch);
  }

  @Public()
  @Throttle({ default: { limit: 600, ttl: 60_000 } })
  @Post('webhooks/whatsapp')
  @HttpCode(200)
  webhook(@Req() req: RawBodyRequest<FastifyRequest>, @Headers('x-hub-signature-256') sig: string | undefined, @Meta() m: RequestMeta) {
    this.auto.checkSignature(req.rawBody, sig);
    return this.auto.handleWebhook(req.body, m);
  }
}
