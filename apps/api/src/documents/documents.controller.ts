import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { LettersService } from './letters.service';
import { ConsentsService } from './consents.service';
import {
  consentKindParam, consentPreviewSchema, consentSignSchema, consentTemplateSchema, deliverSchema, letterKindParam,
  letterRequestSchema, letterUpdateSchema, reasonSchema, templateSchema,
} from './documents.schemas';
import { Public, RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;
const verificationCode = new ZodPipe(z.string().regex(/^[A-Za-z0-9_-]{20,64}$/, 'Código inválido'));
const letterStatus = new ZodPipe(z.enum(['SOLICITADA', 'APROBADA', 'RECHAZADA', 'ENTREGADA', 'CANCELADA']).optional());

/** Cartas (D3) y consentimientos informados (D6). */
@Controller()
export class DocumentsController {
  constructor(private readonly letters: LettersService, private readonly consents: ConsentsService) {}

  // --- Cartas ----------------------------------------------------------
  @Get('letter-templates')
  @RequirePermissions('letters:draft', 'templates:manage')
  letterTemplates(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.letters.templates(a, m); }

  @Put('letter-templates/:kind')
  @RequirePermissions('templates:manage')
  updateLetterTemplate(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('kind', new ZodPipe(letterKindParam)) kind: string,
    @Body(new ZodPipe(templateSchema)) body: In<typeof templateSchema>) {
    return this.letters.updateTemplate(a, kind, body, m);
  }

  @Get('letters')
  @RequirePermissions('letters:draft', 'letters:approve', 'letters:deliver')
  queue(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query('status', letterStatus) status?: string) {
    return this.letters.queue(a, status, m);
  }

  @Get('patients/:id/letters')
  @RequirePermissions('letters:draft', 'letters:approve', 'letters:deliver')
  patientLetters(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.letters.listForPatient(a, id, m);
  }

  @Post('patients/:id/letters')
  @RequirePermissions('letters:draft')
  requestLetter(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(letterRequestSchema)) body: In<typeof letterRequestSchema>) {
    return this.letters.request(a, id, body, m);
  }

  @Get('letters/:id')
  @RequirePermissions('letters:draft', 'letters:approve', 'letters:deliver')
  letter(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.letters.get(a, id, m); }

  @Patch('letters/:id')
  @RequirePermissions('letters:draft', 'letters:approve')
  updateLetter(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(letterUpdateSchema)) body: In<typeof letterUpdateSchema>) {
    return this.letters.update(a, id, body, m);
  }

  @Post('letters/:id/approve')
  @RequirePermissions('letters:approve')
  approve(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.letters.approve(a, id, m); }

  @Post('letters/:id/reject')
  @RequirePermissions('letters:approve')
  reject(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) body: In<typeof reasonSchema>) {
    return this.letters.reject(a, id, body, m);
  }

  @Post('letters/:id/deliver')
  @RequirePermissions('letters:deliver')
  deliver(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(deliverSchema)) body: In<typeof deliverSchema>) {
    return this.letters.deliver(a, id, body, m);
  }

  @Post('letters/:id/cancel')
  @RequirePermissions('letters:draft', 'letters:approve')
  cancelLetter(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) body: In<typeof reasonSchema>) {
    return this.letters.cancel(a, id, body, m);
  }

  @Get('letters/:id/pdf')
  @RequirePermissions('letters:draft', 'letters:approve', 'letters:deliver')
  async letterPdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    const f = await this.letters.pdf(a, id, m);
    return sendFile(res, { ...f, mimeType: 'application/pdf' });
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('public/letters/:code')
  verifyLetter(@Meta() m: RequestMeta, @Param('code', verificationCode) code: string) { return this.letters.verify(code, m); }

  // --- Consentimientos ----------------------------------------------------
  @Get('consent-templates')
  @RequirePermissions('consents:read', 'templates:manage')
  consentTemplates(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query('todas') all?: string) {
    return this.consents.templates(a, all === '1', m);
  }

  @Post('consent-templates/:kind')
  @RequirePermissions('templates:manage')
  newConsentVersion(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('kind', new ZodPipe(consentKindParam)) kind: string,
    @Body(new ZodPipe(consentTemplateSchema)) body: In<typeof consentTemplateSchema>) {
    return this.consents.newVersion(a, kind, body, m);
  }

  @Get('patients/:id/consents')
  @RequirePermissions('consents:read')
  patientConsents(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.consents.list(a, id, m); }

  @Post('patients/:id/consents/preview')
  @HttpCode(200)
  @RequirePermissions('consents:collect')
  preview(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(consentPreviewSchema)) body: In<typeof consentPreviewSchema>) {
    return this.consents.preview(a, id, body, m);
  }

  @Post('patients/:id/consents')
  @RequirePermissions('consents:collect')
  sign(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(consentSignSchema)) body: In<typeof consentSignSchema>) {
    return this.consents.sign(a, id, body, m);
  }

  @Post('consents/:id/revoke')
  @RequirePermissions('consents:manage')
  revoke(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) body: In<typeof reasonSchema>) {
    return this.consents.revoke(a, id, body, m);
  }

  @Get('consents/:id/pdf')
  @RequirePermissions('consents:read')
  async consentPdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    const f = await this.consents.pdf(a, id, m);
    return sendFile(res, { ...f, mimeType: 'application/pdf' });
  }
}
