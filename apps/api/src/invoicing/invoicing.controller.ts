import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { InvoicingService } from './invoicing.service';
import {
  cancelSchema, discardSchema, emailSchema, issueSchema, listSchema, periodSchema, registerSchema, replaceSchema, settingsSchema, taxProfileSchema,
} from './invoicing.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;

export const INVOICE_REGISTER_ROUTE = '/invoices/:id/register';

/** Facturación CFDI 4.0. Recepción y Dirección (también la global); la configuración, solo Dirección. */
@Controller()
@RequirePermissions('invoices:issue')
export class InvoicingController {
  constructor(private readonly inv: InvoicingService) {}

  @Get('invoicing/settings')
  settings(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.inv.settings(a, m); }

  @Put('invoicing/settings')
  @RequirePermissions('settings:manage')
  updateSettings(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(settingsSchema)) b: In<typeof settingsSchema>) {
    return this.inv.updateSettings(a, b, m);
  }

  @Get('patients/:id/invoicing')
  patient(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.inv.patient(a, id, m); }

  @Post('patients/:id/tax-profiles')
  addProfile(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(taxProfileSchema)) b: In<typeof taxProfileSchema>) { return this.inv.addProfile(a, id, b, m); }

  @Post('tax-profiles/:id/archive')
  @HttpCode(200)
  archiveProfile(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.inv.archiveProfile(a, id, m); }

  @Post('payments/:id/invoice')
  issue(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(issueSchema)) b: In<typeof issueSchema>) { return this.inv.issue(a, id, b, m); }

  @Get('invoices')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(listSchema)) q: In<typeof listSchema>) { return this.inv.list(a, q, m); }

  @Get('invoices/pending-work')
  pendingWork(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.inv.pendingWork(a, m); }

  @Get('invoices/global')
  @RequirePermissions('invoices:global')
  globalPreview(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(periodSchema)) q: In<typeof periodSchema>) {
    return this.inv.globalPreview(a, q, m);
  }

  @Post('invoices/global')
  @RequirePermissions('invoices:global')
  issueGlobal(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(periodSchema)) b: In<typeof periodSchema>) {
    return this.inv.issueGlobal(a, b, m);
  }

  @Get('invoices/:id')
  detail(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.inv.detail(a, id, m); }

  /** Modo portal: sube el XML (y el PDF, opcional) que entregó el SAT. */
  @Post(INVOICE_REGISTER_ROUTE.slice(1))
  @HttpCode(200)
  register(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(registerSchema)) b: In<typeof registerSchema>) { return this.inv.register(a, id, b, m); }

  @Post('invoices/:id/discard')
  @HttpCode(200)
  discard(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(discardSchema)) b: In<typeof discardSchema>) { return this.inv.discard(a, id, b, m); }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(cancelSchema)) b: In<typeof cancelSchema>) { return this.inv.cancel(a, id, b, m); }

  @Post('invoices/:id/replace')
  replace(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(replaceSchema)) b: In<typeof replaceSchema>) { return this.inv.replace(a, id, b, m); }

  @Post('invoices/:id/refresh')
  @HttpCode(200)
  refresh(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.inv.refresh(a, id, m); }

  @Post('invoices/:id/email')
  @HttpCode(200)
  email(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(emailSchema)) b: In<typeof emailSchema>) { return this.inv.email(a, id, b, m); }

  @Get('invoices/:id/pdf')
  async pdf(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, { ...(await this.inv.pdf(a, id, m)), mimeType: 'application/pdf' });
  }

  @Get('invoices/:id/xml')
  async xml(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    return sendFile(res, { ...(await this.inv.xml(a, id, m)), mimeType: 'application/xml' });
  }
}
