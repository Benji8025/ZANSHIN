import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { DashboardService } from './dashboard.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const query = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mes inválido (AAAA-MM)') });

/** Tableros de Dirección (Fase 5e). */
@Controller()
@RequirePermissions('finance:reports')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('reports/dashboard')
  get(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(query)) q: z.infer<typeof query>) {
    return this.dashboard.dashboard(a, q.month, m);
  }
}
