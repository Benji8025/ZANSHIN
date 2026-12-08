import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RemindersService } from './reminders.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
const tomorrow = () => new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
const sendSchema = z.object({ channel: z.enum(['WHATSAPP', 'EMAIL']), guardianId: z.uuid().nullable().default(null) });
const respondSchema = z.object({
  status: z.enum(['CONFIRMADO', 'CANCELADO_POR_PACIENTE', 'SIN_RESPUESTA', 'FALLIDO']),
  note: z.string().trim().max(500).optional(),
});

@Controller()
@RequirePermissions('reminders:manage')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  /** Citas del día indicado (por defecto mañana) para enviar recordatorios. */
  @Get('reminders/pending')
  pending(@CurrentActor() a: Actor, @Meta() m: RequestMeta,
          @Query(new ZodPipe(z.object({ date: z.iso.date().optional() }))) q: { date?: string }) {
    return this.reminders.pending(a, q.date ?? tomorrow(), m);
  }

  @Post('appointments/:id/reminders')
  send(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
       @Body(new ZodPipe(sendSchema)) b: z.infer<typeof sendSchema>) {
    return this.reminders.send(a, id, b.channel, b.guardianId, m);
  }

  @Patch('reminders/:id')
  respond(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
          @Body(new ZodPipe(respondSchema)) b: z.infer<typeof respondSchema>) {
    return this.reminders.respond(a, id, b.status, b.note, m);
  }
}
