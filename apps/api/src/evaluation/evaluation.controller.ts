import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { PsychometricsService } from './psychometrics.service';
import { ReportsService } from './reports.service';
import { createReportSchema, createResultSchema, updateReportSchema, voidSchema } from './evaluation.schemas';
import { uploadSchema } from '../common/files';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;
export const PSYCHOMETRIC_FILE_ROUTE = '/psychometrics/:id/files';

/** Evaluación psicológica: pruebas (D5, todo el equipo) e informes firmados. */
@Controller()
export class EvaluationController {
  constructor(private readonly tests: PsychometricsService, private readonly reports: ReportsService) {}

  @Get('psychometrics/instruments')
  @RequirePermissions('psychometrics:read')
  instruments() { return this.tests.instruments(); }

  @Get('patients/:id/psychometrics')
  @RequirePermissions('psychometrics:read')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.tests.list(a, id, m);
  }

  @Post('patients/:id/psychometrics')
  @RequirePermissions('psychometrics:write')
  create(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createResultSchema)) body: In<typeof createResultSchema>) {
    return this.tests.create(a, id, body, m);
  }

  @Post('psychometrics/:id/void')
  @RequirePermissions('psychometrics:read')   // el servicio exige ser quien la aplicó o Dirección
  voidResult(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(voidSchema)) body: In<typeof voidSchema>) {
    return this.tests.void(a, id, body, m);
  }

  @Post(PSYCHOMETRIC_FILE_ROUTE.slice(1))
  @RequirePermissions('psychometrics:write')
  addFile(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(uploadSchema)) body: In<typeof uploadSchema>) {
    return this.tests.addFile(a, id, body, m);
  }

  @Get('psychometric-files/:id')
  @RequirePermissions('psychometrics:read')
  async file(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, await this.tests.file(a, id, m));
  }

  // --- Informes -------------------------------------------------------
  @Get('patients/:id/reports')
  @RequirePermissions('psychometrics:read')
  listReports(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.reports.list(a, id, m);
  }

  @Post('patients/:id/reports')
  @RequirePermissions('psychometrics:write')
  createReport(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createReportSchema)) body: In<typeof createReportSchema>) {
    return this.reports.create(a, id, body, m);
  }

  @Get('reports/:id')
  @RequirePermissions('psychometrics:read')
  getReport(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.reports.get(a, id, m);
  }

  @Patch('reports/:id')
  @RequirePermissions('psychometrics:write')
  updateReport(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateReportSchema)) body: In<typeof updateReportSchema>) {
    return this.reports.update(a, id, body, m);
  }

  @Delete('reports/:id')
  @RequirePermissions('psychometrics:write')
  deleteReport(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.reports.remove(a, id, m);
  }

  @Post('reports/:id/sign')
  @RequirePermissions('psychometrics:write')
  signReport(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.reports.sign(a, id, m);
  }

  @Get('reports/:id/pdf')
  @RequirePermissions('psychometrics:read')
  async reportPdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, { ...(await this.reports.pdf(a, id, m)), mimeType: 'application/pdf' });
  }
}
