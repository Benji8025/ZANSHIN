import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PatientsService } from './patients.service';
import {
  assignmentStatusSchema, createAssignmentSchema, createPatientSchema, CreatePatient, guardianSchema, Guardian,
  listPatientsSchema, statusChangeSchema, updatePatientSchema, UpdatePatient,
} from './patients.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
const guardianPatch = z.object({
  fullName: z.string().trim().min(2).max(200).optional(),
  relationship: z.string().trim().min(2).max(60).optional(),
  phone: z.string().trim().min(7).max(30).optional(),
  email: z.email().max(200).optional(),
  isLegalRepresentative: z.boolean().optional(),
  signsConsents: z.boolean().optional(),
  receivesReminders: z.boolean().optional(),
});

@Controller()
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Get('patients')
  @RequirePermissions('patients:read_all', 'patients:read_assigned')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(listPatientsSchema)) q: z.infer<typeof listPatientsSchema>) {
    return this.patients.list(a, q, m);
  }

  @Get('patients/:id')
  @RequirePermissions('patients:read_all', 'patients:read_assigned')
  get(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.patients.get(a, id, m);
  }

  @Post('patients')
  @RequirePermissions('patients:create')
  create(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(createPatientSchema)) b: CreatePatient) {
    return this.patients.create(a, b, m);
  }

  @Patch('patients/:id')
  @RequirePermissions('patients:update_admin')
  update(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(updatePatientSchema)) b: UpdatePatient) {
    return this.patients.update(a, id, b, m);
  }

  @Post('patients/:id/status')
  @RequirePermissions('patients:status_global')
  status(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(statusChangeSchema)) b: z.infer<typeof statusChangeSchema>) {
    return this.patients.changeStatus(a, id, b.status, b.reason, m);
  }

  @Get('patients/:id/status-history')
  @RequirePermissions('patients:read_all', 'patients:read_assigned')
  history(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.patients.statusHistory(a, id, m);
  }

  @Post('patients/:id/guardians')
  @RequirePermissions('patients:update_admin')
  addGuardian(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
              @Body(new ZodPipe(guardianSchema)) b: Guardian) {
    return this.patients.addGuardian(a, id, b, m);
  }

  @Patch('guardians/:id')
  @RequirePermissions('patients:update_admin')
  updateGuardian(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
                 @Body(new ZodPipe(guardianPatch)) b: z.infer<typeof guardianPatch>) {
    return this.patients.updateGuardian(a, id, b, m);
  }

  @Delete('guardians/:id')
  @RequirePermissions('patients:update_admin')
  archiveGuardian(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.patients.archiveGuardian(a, id, m);
  }

  @Post('patients/:id/assignments')
  @RequirePermissions('assignments:manage')
  assign(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
         @Body(new ZodPipe(createAssignmentSchema)) b: z.infer<typeof createAssignmentSchema>) {
    return this.patients.addAssignment(a, id, b.professionalId, b.isPrimary, m);
  }

  @Post('assignments/:id/status')
  @RequirePermissions('assignments:manage', 'assignments:status_own')
  assignmentStatus(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
                   @Body(new ZodPipe(assignmentStatusSchema)) b: z.infer<typeof assignmentStatusSchema>) {
    return this.patients.changeAssignmentStatus(a, id, b.status, b.reason, m);
  }
}
