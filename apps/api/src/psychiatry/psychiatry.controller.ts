import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { PrescriptionsService } from './prescriptions.service';
import { MedicationsService } from './medications.service';
import { StudiesService } from './studies.service';
import {
  cancelSchema, createPrescriptionSchema, endMedicationSchema, externalMedicationSchema, orderStudySchema,
  studyFileSchema, studyResultSchema,
} from './psychiatry.schemas';
import { Public, RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;

/** Ruta de subida de archivos: única con un límite de cuerpo mayor (10 MB en base64). */
export const STUDY_FILE_ROUTE = '/studies/:id/files';
const verificationCode = new ZodPipe(z.string().regex(/^[A-Za-z0-9_-]{20,64}$/, 'Código inválido'));

export function sendFile(reply: FastifyReply, f: { filename: string; mimeType: string; buffer: Buffer }) {
  const ascii = f.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  reply.header('Content-Type', f.mimeType);
  reply.header('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  return f.buffer;
}

/**
 * Psiquiatría (Fase 3): recetas, medicamentos activos y estudios.
 * El rol lo decide PolicyGuard; a qué paciente, el servicio y la RLS.
 */
@Controller()
export class PsychiatryController {
  constructor(
    private readonly rx: PrescriptionsService,
    private readonly meds: MedicationsService,
    private readonly studies: StudiesService,
  ) {}

  // --- Recetas ------------------------------------------------------------
  @Get('patients/:id/prescriptions')
  @RequirePermissions('prescriptions:read')
  listRx(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.rx.list(a, id, m);
  }

  @Post('patients/:id/prescriptions')
  @RequirePermissions('prescriptions:write')
  createRx(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createPrescriptionSchema)) body: In<typeof createPrescriptionSchema>) {
    return this.rx.create(a, id, body, m);
  }

  @Get('prescriptions/:id')
  @RequirePermissions('prescriptions:read')
  getRx(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.rx.get(a, id, m);
  }

  @Get('prescriptions/:id/pdf')
  @RequirePermissions('prescriptions:read')
  async rxPdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    const f = await this.rx.pdf(a, id, m);
    return sendFile(res, { ...f, mimeType: 'application/pdf' });
  }

  @Post('prescriptions/:id/cancel')
  @RequirePermissions('prescriptions:cancel')
  cancelRx(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(cancelSchema)) body: In<typeof cancelSchema>) {
    return this.rx.cancel(a, id, body, m);
  }

  /** Verificación del QR: pública, con límite de peticiones propio. */
  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('public/prescriptions/:code')
  verifyRx(@Meta() m: RequestMeta, @Param('code', verificationCode) code: string) {
    return this.rx.verify(code, m);
  }

  // --- Medicamentos activos (capa compartida) -----------------------------
  @Get('patients/:id/medications')
  @RequirePermissions('clinical_shared:read')
  listMeds(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.meds.list(a, id, m);
  }

  @Post('patients/:id/medications')
  @RequirePermissions('medications:manage')
  addMed(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(externalMedicationSchema)) body: In<typeof externalMedicationSchema>) {
    return this.meds.addExternal(a, id, body, m);
  }

  @Post('medications/:id/end')
  @RequirePermissions('medications:manage')
  endMed(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(endMedicationSchema)) body: In<typeof endMedicationSchema>) {
    return this.meds.end(a, id, body, m);
  }

  // --- Estudios -------------------------------------------------------------
  @Get('patients/:id/studies')
  @RequirePermissions('medical_studies:read')
  listStudies(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.studies.list(a, id, m);
  }

  @Post('patients/:id/studies')
  @RequirePermissions('medical_studies:order')
  orderStudy(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(orderStudySchema)) body: In<typeof orderStudySchema>) {
    return this.studies.order(a, id, body, m);
  }

  @Get('studies/:id/pdf')
  @RequirePermissions('medical_studies:read')
  async studyPdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    const f = await this.studies.pdf(a, id, m);
    return sendFile(res, { ...f, mimeType: 'application/pdf' });
  }

  @Post('studies/:id/result')
  @RequirePermissions('medical_studies:result')
  studyResult(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(studyResultSchema)) body: In<typeof studyResultSchema>) {
    return this.studies.result(a, id, body, m);
  }

  @Post(STUDY_FILE_ROUTE.slice(1))
  @RequirePermissions('medical_studies:result')
  studyFile(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(studyFileSchema)) body: In<typeof studyFileSchema>) {
    return this.studies.addFile(a, id, body, m);
  }

  @Get('study-files/:id')
  @RequirePermissions('medical_studies:read')
  async getStudyFile(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, await this.studies.file(a, id, m));
  }

  @Post('studies/:id/cancel')
  @RequirePermissions('medical_studies:cancel')
  cancelStudy(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(cancelSchema)) body: In<typeof cancelSchema>) {
    return this.studies.cancel(a, id, body, m);
  }
}
