import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { BillingService } from './billing.service';
import {
  chargeSchema, closeCashSchema, discountSchema, openCashSchema, packageSchema, paymentSchema, rangeSchema, reasonSchema, settingsSchema,
} from './billing.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { sendFile } from '../psychiatry/psychiatry.controller';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;

/** Cobros, paquetes y caja (Fase 5a). Solo Recepción y Dirección. */
@Controller()
@RequirePermissions('payments:manage')
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('patients/:id/account')
  account(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.billing.account(a, id, m); }

  @Post('patients/:id/charges')
  addCharge(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(chargeSchema)) b: In<typeof chargeSchema>) { return this.billing.addCharge(a, id, b, m); }

  @Post('charges/:id/discount')
  @HttpCode(200)
  discount(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(discountSchema)) b: In<typeof discountSchema>) { return this.billing.discount(a, id, b, m); }

  @Post('charges/:id/cancel')
  @HttpCode(200)
  cancelCharge(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) b: In<typeof reasonSchema>) { return this.billing.cancelCharge(a, id, b, m); }

  @Post('patients/:id/packages')
  addPackage(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(packageSchema)) b: In<typeof packageSchema>) { return this.billing.addPackage(a, id, b, m); }

  @Post('packages/:id/cancel')
  @HttpCode(200)
  cancelPackage(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) b: In<typeof reasonSchema>) { return this.billing.cancelPackage(a, id, b, m); }

  @Post('patients/:id/payments')
  pay(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(paymentSchema)) b: In<typeof paymentSchema>) { return this.billing.pay(a, id, b, m); }

  @Post('payments/:id/void')
  @HttpCode(200)
  voidPayment(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(reasonSchema)) b: In<typeof reasonSchema>) { return this.billing.voidPayment(a, id, b, m); }

  @Get('payments/:id/receipt.pdf')
  async receipt(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string, @Res({ passthrough: true }) res: FastifyReply) {
    const f = await this.billing.receipt(a, id, m);
    return sendFile(res, { ...f, mimeType: 'application/pdf' });
  }

  @Get('billing/deposits-pending')
  depositsPending(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query('days') days?: string) {
    const d = Math.min(Math.max(Number.parseInt(days ?? '7', 10) || 7, 1), 31);
    return this.billing.depositsPending(a, d, m);
  }

  @Get('billing/pending')
  pending(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.billing.pending(a, m); }

  @Get('cash/current')
  currentCash(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.billing.currentCash(a, m); }

  @Post('cash/open')
  openCash(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(openCashSchema)) b: In<typeof openCashSchema>) {
    return this.billing.openCash(a, b, m);
  }

  @Post('cash/close')
  @HttpCode(200)
  closeCash(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(closeCashSchema)) b: In<typeof closeCashSchema>) {
    return this.billing.closeCash(a, b, m);
  }

  @Get('cash/sessions')
  cashHistory(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(rangeSchema)) q: In<typeof rangeSchema>) {
    return this.billing.cashHistory(a, q, m);
  }

  @Get('cash/sessions/:id')
  cashSession(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) { return this.billing.cashSession(a, id, m); }

  @Get('billing/settings')
  settings(@CurrentActor() a: Actor, @Meta() m: RequestMeta) { return this.billing.settings(a, m); }

  @Put('billing/settings')
  @RequirePermissions('settings:manage')
  updateSettings(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(settingsSchema)) b: In<typeof settingsSchema>) {
    return this.billing.updateSettings(a, b, m);
  }
}
