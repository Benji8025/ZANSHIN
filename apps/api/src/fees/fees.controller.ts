import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { FeesService } from './fees.service';
import { feeSettingsSchema, rateSchema, reportSchema } from './fees.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

type In<S extends z.ZodType> = z.infer<S>;

/** Honorarios: Dirección define porcentajes y ve todo; cada profesional consulta lo suyo. */
@Controller('fees')
@RequirePermissions('fees:manage')
export class FeesController {
  constructor(private readonly fees: FeesService) {}

  @Get('rates')
  rates(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.fees.rates(a, m); }

  @Post('rates')
  setRate(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(rateSchema)) b: In<typeof rateSchema>) { return this.fees.setRate(a, b, m); }

  @Delete('rates/:id')
  deleteRate(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', new ParseUUIDPipe()) id: string) { return this.fees.deleteRate(a, id, m); }

  @Put('settings')
  settings(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(feeSettingsSchema)) b: In<typeof feeSettingsSchema>) {
    return this.fees.updateSettings(a, b, m);
  }

  @Get('report')
  @RequirePermissions('fees:manage', 'fees:read_own')
  report(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(reportSchema)) q: In<typeof reportSchema>) { return this.fees.report(a, q, m); }

  @Get('report.csv')
  @RequirePermissions('fees:manage', 'fees:read_own')
  async csv(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(reportSchema)) q: In<typeof reportSchema>,
    @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, { ...(await this.fees.csv(a, q, m)), mimeType: 'text/csv; charset=utf-8' });
  }
}
