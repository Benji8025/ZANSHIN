import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { ArcoService } from './arco.service';
import { createArcoSchema, executeArcoSchema, listArcoSchema, respondArcoSchema } from './arco.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

type In<S extends z.ZodType> = z.infer<S>;
const uuid = new ParseUUIDPipe();

/** Derechos ARCO (Fase 6a). */
@Controller('arco')
@RequirePermissions('arco:register')
export class ArcoController {
  constructor(private readonly arco: ArcoService) {}

  @Get()
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(listArcoSchema)) q: In<typeof listArcoSchema>) { return this.arco.list(a, q, m); }

  /** Expedientes bloqueados y su plazo de conservación (solo Dirección). */
  @Get('retention')
  @RequirePermissions('arco:resolve')
  retention(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.arco.retention(a, m); }

  @Get(':id')
  get(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.arco.get(a, id, m); }

  @Post()
  create(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(createArcoSchema)) b: In<typeof createArcoSchema>) {
    return this.arco.create(a, b, m);
  }

  @Post(':id/respond')
  @RequirePermissions('arco:resolve')
  respond(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Body(new ZodPipe(respondArcoSchema)) b: In<typeof respondArcoSchema>) {
    return this.arco.respond(a, id, b, m);
  }

  @Post(':id/execute')
  @RequirePermissions('arco:resolve')
  execute(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Body(new ZodPipe(executeArcoSchema)) b: In<typeof executeArcoSchema>) {
    return this.arco.execute(a, id, b, m);
  }

  @Get(':id/access-report.pdf')
  @RequirePermissions('arco:resolve')
  async report(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    const r = await this.arco.accessReport(a, id, m);
    return sendFile(reply, { filename: r.filename, mimeType: 'application/pdf', buffer: r.pdf });
  }
}
