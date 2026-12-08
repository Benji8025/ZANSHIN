import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { ClinicalService } from './clinical.service';
import { NotesService } from './notes.service';
import { SharesService } from './shares.service';
import {
  addendumSchema, createDiagnosisSchema, createNoteSchema, shareDecisionSchema, shareProposalSchema,
  shareProposeFromRequestSchema, shareRejectSchema, shareRequestSchema, updateDiagnosisSchema, updateNoteSchema,
  updateSummarySchema,
} from './clinical.schemas';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
type In<S extends z.ZodType> = z.infer<S>;

/**
 * Capa clínica. Recepción no tiene ninguno de estos permisos.
 * Lo que el rol permite lo decide PolicyGuard; a qué paciente o nota, el servicio y la RLS.
 */
@Controller()
export class ClinicalController {
  constructor(
    private readonly clinical: ClinicalService,
    private readonly notes: NotesService,
    private readonly shares: SharesService,
  ) {}

  // --- Ficha clínica y diagnósticos (capa compartida) -----------------
  @Get('patients/:id/clinical')
  @RequirePermissions('clinical_shared:read')
  getSummary(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.clinical.get(a, id, m);
  }

  @Put('patients/:id/clinical')
  @RequirePermissions('clinical_shared:write')
  putSummary(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateSummarySchema)) body: In<typeof updateSummarySchema>) {
    return this.clinical.update(a, id, body, m);
  }

  @Post('patients/:id/diagnoses')
  @RequirePermissions('clinical_shared:write')
  addDiagnosis(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createDiagnosisSchema)) body: In<typeof createDiagnosisSchema>) {
    return this.clinical.addDiagnosis(a, id, body, m);
  }

  @Patch('diagnoses/:id')
  @RequirePermissions('clinical_shared:write')
  updateDiagnosis(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateDiagnosisSchema)) body: In<typeof updateDiagnosisSchema>) {
    return this.clinical.updateDiagnosis(a, id, body, m);
  }

  // --- Notas detalladas ---------------------------------------------------
  @Get('patients/:id/notes')
  @RequirePermissions('clinical_notes:write_own', 'clinical_notes:read_all')
  listNotes(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.notes.list(a, id, m);
  }

  @Post('patients/:id/notes')
  @RequirePermissions('clinical_notes:write_own')
  createNote(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(createNoteSchema)) body: In<typeof createNoteSchema>) {
    return this.notes.create(a, id, body, m);
  }

  @Get('notes/:id')
  @RequirePermissions('clinical_notes:write_own', 'clinical_notes:read_all')
  getNote(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.notes.get(a, id, m);
  }

  @Patch('notes/:id')
  @RequirePermissions('clinical_notes:write_own')
  updateNote(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateNoteSchema)) body: In<typeof updateNoteSchema>) {
    return this.notes.update(a, id, body, m);
  }

  @Delete('notes/:id')
  @RequirePermissions('clinical_notes:write_own')
  deleteNote(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.notes.remove(a, id, m);
  }

  @Post('notes/:id/sign')
  @RequirePermissions('clinical_notes:write_own')
  signNote(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.notes.sign(a, id, m);
  }

  @Post('notes/:id/addenda')
  @RequirePermissions('clinical_notes:write_own')
  addAddendum(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(addendumSchema)) body: In<typeof addendumSchema>) {
    return this.notes.addAddendum(a, id, body, m);
  }

  // --- Compartir notas (D4) -----------------------------------------------
  @Get('shares')
  @RequirePermissions('share:request', 'share:approve')
  listShares(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.shares.list(a, m);
  }

  @Post('patients/:id/share-requests')
  @RequirePermissions('share:request')
  requestShare(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareRequestSchema)) body: In<typeof shareRequestSchema>) {
    return this.shares.request(a, id, body, m);
  }

  @Post('patients/:id/shares')
  @RequirePermissions('share:request')
  proposeShare(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareProposalSchema)) body: In<typeof shareProposalSchema>) {
    return this.shares.propose(a, id, body, m);
  }

  @Post('shares/:id/propose')
  @RequirePermissions('share:request')
  proposeFromRequest(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareProposeFromRequestSchema)) body: In<typeof shareProposeFromRequestSchema>) {
    return this.shares.proposeFromRequest(a, id, body, m);
  }

  @Post('shares/:id/decline')
  @RequirePermissions('share:request')
  decline(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareRejectSchema)) body: In<typeof shareRejectSchema>) {
    return this.shares.decline(a, id, body, m);
  }

  @Post('shares/:id/approve')
  @RequirePermissions('share:approve')
  approve(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareDecisionSchema)) body: In<typeof shareDecisionSchema>) {
    return this.shares.approve(a, id, body, m);
  }

  @Post('shares/:id/reject')
  @RequirePermissions('share:approve')
  reject(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareRejectSchema)) body: In<typeof shareRejectSchema>) {
    return this.shares.reject(a, id, body, m);
  }

  @Post('shares/:id/revoke')
  @RequirePermissions('share:request', 'share:approve')
  revoke(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
    @Body(new ZodPipe(shareDecisionSchema)) body: In<typeof shareDecisionSchema>) {
    return this.shares.revoke(a, id, body, m);
  }
}
