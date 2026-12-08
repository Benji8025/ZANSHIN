import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AppointmentsService } from './appointments.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { DbService } from '../db/db.service';

const uuid = new ParseUUIDPipe();
const datetime = z.iso.datetime({ offset: true });
const STATUSES = ['PROGRAMADA', 'CONFIRMADA', 'ASISTIO', 'CANCELO', 'NO_ASISTIO'] as const;

const listSchema = z.object({
  from: datetime, to: datetime,
  professionalId: z.uuid().optional(), patientId: z.uuid().optional(), status: z.enum(STATUSES).optional(),
});
const createSchema = z.object({
  patientId: z.uuid(), professionalId: z.uuid(), serviceTypeId: z.uuid(), start: datetime,
  durationMinutes: z.number().int().min(10).max(240).optional(),
  modality: z.enum(['PRESENCIAL', 'EN_LINEA']),
  roomId: z.uuid().nullable().optional(),
  adminNotes: z.string().max(500).optional(),
  allowOutsideSchedule: z.boolean().default(false),
});
const updateSchema = z.object({
  start: datetime.optional(),
  durationMinutes: z.number().int().min(10).max(240).optional(),
  modality: z.enum(['PRESENCIAL', 'EN_LINEA']).optional(),
  roomId: z.uuid().nullable().optional(),
  adminNotes: z.string().max(500).nullable().optional(),
  allowOutsideSchedule: z.boolean().default(false),
});
const statusSchema = z.object({
  status: z.enum(STATUSES), reason: z.string().trim().max(500).optional(),
  /** Cancelación tardía que no es culpa del paciente: el anticipo se abona a la siguiente cita en vez de retenerse. */
  keepDeposit: z.boolean().optional(),
});
const availabilitySchema = z.object({ professionalId: z.uuid(), date: z.iso.date(), serviceTypeId: z.uuid() });

@Controller()
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService, private readonly db: DbService) {}

  @Get('appointments')
  @RequirePermissions('agenda:read_all', 'agenda:manage_own')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>) {
    return this.appointments.list(a, q, m);
  }

  @Get('appointments/:id')
  @RequirePermissions('agenda:read_all', 'agenda:manage_own')
  get(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.db.asActor(a, m, (db) => this.appointments.get(db, id));
  }

  @Get('appointments/:id/history')
  @RequirePermissions('agenda:read_all', 'agenda:manage_own')
  history(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.appointments.history(a, id, m);
  }

  @Post('appointments')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  create(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(createSchema)) b: z.infer<typeof createSchema>) {
    return this.appointments.create(a, b, m);
  }

  @Patch('appointments/:id')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  update(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(updateSchema)) b: z.infer<typeof updateSchema>) {
    return this.appointments.update(a, id, b, m);
  }

  @Post('appointments/:id/status')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  status(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(statusSchema)) b: z.infer<typeof statusSchema>) {
    return this.appointments.changeStatus(a, id, b.status, b.reason, m, { keepDeposit: b.keepDeposit });
  }

  @Get('availability')
  @RequirePermissions('agenda:read_all', 'agenda:manage_own')
  availability(@CurrentActor() a: Actor, @Meta() m: RequestMeta,
               @Query(new ZodPipe(availabilitySchema)) q: z.infer<typeof availabilitySchema>) {
    return this.appointments.availability(a, q, m);
  }
}
