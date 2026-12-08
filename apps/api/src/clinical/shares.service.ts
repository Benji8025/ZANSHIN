import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess } from './clinical.service';
import {
  shareDecisionSchema, shareProposalSchema, shareProposeFromRequestSchema, shareRejectSchema, shareRequestSchema,
} from './clinical.schemas';

interface ShareRow {
  id: string; patient_id: string; author_id: string; grantee_id: string; status: string; requested_by: string;
  paciente: string; autor: string; receptor: string;
}

const LINK = '/compartir';

/**
 * Compartir notas detalladas (D4):
 *   un profesional SOLICITA → el autor PROPONE (alcance y vigencia) → Dirección APRUEBA → se avisa a quien recibe.
 * El autor también puede proponer directamente. La concesión expira sola y puede revocarse.
 * La base de datos impone las transiciones (trigger) aunque la API fallara.
 */
@Injectable()
export class SharesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly notices: NotificationsService) {}

  list(actor: Actor, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => (await db.query(
      `SELECT s.id, s.patient_id, s.status, s.scope, cardinality(s.note_ids) AS notas_seleccionadas, s.valid_until,
              s.request_reason, s.proposal_reason, s.decision_reason, s.created_at, s.proposed_at, s.decided_at, s.revoked_at,
              s.author_id, s.grantee_id, s.requested_by,
              (s.status = 'APROBADA' AND s.valid_until > now()) AS vigente,
              concat_ws(' ', p.first_name, p.last_name) AS paciente,
              ${name('s.author_id')} AS autor, ${name('s.grantee_id')} AS receptor,
              (SELECT full_name FROM users WHERE id = s.decided_by) AS decidido_por
         FROM note_shares s LEFT JOIN patients p ON p.id = s.patient_id
        ORDER BY (s.status IN ('SOLICITADA','PROPUESTA')) DESC, s.updated_at DESC
        LIMIT 300`)).rows);
  }

  /** Otro profesional del equipo pide acceso a las notas de un autor. */
  request(actor: Actor, patientId: string, input: z.infer<typeof shareRequestSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo) throw new ForbiddenException('Solo el equipo tratante actual puede solicitar notas');
      if (input.authorId === actor.userId) throw new BadRequestException('No necesitas solicitar tus propias notas');
      const { rows: [s] } = await db.query<{ id: string }>(
        `INSERT INTO note_shares (clinic_id, patient_id, author_id, grantee_id, status, requested_by, request_reason)
         VALUES (app_clinic_id(), $1, $2, app_user_id(), 'SOLICITADA', app_user_id(), $3) RETURNING id`,
        [patientId, input.authorId, input.reason]);
      const row = await this.load(db, s.id);
      await this.audit.log(db, { action: 'SHARE_REQUESTED', entityType: 'note_share', entityId: s.id, patientId });
      await this.notices.notify(db, [input.authorId], { kind: 'SHARE_REQUESTED', link: LINK,
        title: `${row.receptor} solicita acceso a tus notas de ${row.paciente}` });
      return { id: s.id };
    });
  }

  /** El autor propone compartir sus notas; pasa a Dirección. */
  propose(actor: Actor, patientId: string, input: z.infer<typeof shareProposalSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo) throw new ForbiddenException('Solo el equipo tratante actual puede compartir notas');
      if (input.granteeId === actor.userId) throw new BadRequestException('No puedes compartirte tus propias notas');
      await this.assertSelection(db, patientId, input.scope, input.noteIds);
      const { rows: [s] } = await db.query<{ id: string }>(
        `INSERT INTO note_shares (clinic_id, patient_id, author_id, grantee_id, status, scope, note_ids, valid_until,
                                  requested_by, proposal_reason, proposed_at)
         VALUES (app_clinic_id(), $1, app_user_id(), $2, 'PROPUESTA', $3, $4, now() + make_interval(days => $5),
                 app_user_id(), $6, now()) RETURNING id`,
        [patientId, input.granteeId, input.scope, input.scope === 'SELECCION' ? input.noteIds : null, input.validDays, input.reason]);
      await this.afterProposal(db, actor, s.id);
      return { id: s.id };
    });
  }

  /** El autor convierte una solicitud recibida en propuesta. */
  proposeFromRequest(actor: Actor, id: string, input: z.infer<typeof shareProposeFromRequestSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      this.expect(s, 'SOLICITADA', s.author_id === actor.userId, 'Solo el autor de las notas responde la solicitud');
      await this.assertSelection(db, s.patient_id, input.scope, input.noteIds);
      await db.query(
        `UPDATE note_shares SET status = 'PROPUESTA', scope = $2, note_ids = $3, valid_until = now() + make_interval(days => $4),
                proposal_reason = $5, proposed_at = now() WHERE id = $1`,
        [id, input.scope, input.scope === 'SELECCION' ? input.noteIds : null, input.validDays, input.reason]);
      await this.afterProposal(db, actor, id);
      return { ok: true };
    });
  }

  decline(actor: Actor, id: string, input: z.infer<typeof shareRejectSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      this.expect(s, 'SOLICITADA', s.author_id === actor.userId, 'Solo el autor de las notas responde la solicitud');
      await db.query(`UPDATE note_shares SET status = 'DECLINADA', decision_reason = $2, decided_at = now() WHERE id = $1`, [id, input.reason]);
      await this.audit.log(db, { action: 'SHARE_DECLINED', entityType: 'note_share', entityId: id, patientId: s.patient_id });
      await this.notices.notify(db, [s.grantee_id], { kind: 'SHARE_DECLINED', link: LINK,
        title: `${s.autor} no aceptó compartir sus notas de ${s.paciente}`, body: input.reason });
      return { ok: true };
    });
  }

  approve(actor: Actor, id: string, input: z.infer<typeof shareDecisionSchema>, meta: RequestMeta) {
    return this.decide(actor, id, 'APROBADA', input.reason, meta);
  }

  reject(actor: Actor, id: string, input: z.infer<typeof shareRejectSchema>, meta: RequestMeta) {
    return this.decide(actor, id, 'RECHAZADA', input.reason, meta);
  }

  revoke(actor: Actor, id: string, input: z.infer<typeof shareDecisionSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      const isDirector = actor.roles.includes('DIRECCION');
      if (s.status === 'PROPUESTA') this.expect(s, 'PROPUESTA', s.author_id === actor.userId, 'Solo el autor retira su propuesta');
      else this.expect(s, 'APROBADA', s.author_id === actor.userId || isDirector, 'Solo el autor o Dirección revocan el acceso');
      await db.query(`UPDATE note_shares SET status = 'REVOCADA', revoked_by = app_user_id(), revoked_at = now(),
                             decision_reason = coalesce($2, decision_reason) WHERE id = $1`, [id, input.reason ?? null]);
      await this.audit.log(db, { action: 'SHARE_REVOKED', entityType: 'note_share', entityId: id, patientId: s.patient_id });
      if (s.status === 'APROBADA') {
        await this.notices.notify(db, [s.grantee_id, s.author_id].filter((u) => u !== actor.userId), { kind: 'SHARE_REVOKED', link: LINK,
          title: `Se revocó el acceso de ${s.receptor} a las notas de ${s.autor} sobre ${s.paciente}` });
      }
      return { ok: true };
    });
  }

  // -------------------------------------------------------------------
  private decide(actor: Actor, id: string, status: 'APROBADA' | 'RECHAZADA', reason: string | undefined, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      this.expect(s, 'PROPUESTA', actor.roles.includes('DIRECCION'), 'Solo Dirección aprueba o rechaza');
      const { rows: [u] } = await db.query<{ valid_until: Date }>(
        `UPDATE note_shares SET status = $2, decided_by = app_user_id(), decided_at = now(), decision_reason = $3
          WHERE id = $1 RETURNING valid_until`, [id, status, reason ?? null]);
      await this.audit.log(db, { action: status === 'APROBADA' ? 'SHARE_APPROVED' : 'SHARE_REJECTED', entityType: 'note_share',
        entityId: id, patientId: s.patient_id });
      if (status === 'APROBADA') {
        const until = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: await this.tz(db) })
          .format(u.valid_until);
        await this.notices.notify(db, [s.grantee_id], { kind: 'SHARE_GRANTED', link: `/pacientes/${s.patient_id}?seccion=notas`,
          title: `Ya puedes consultar las notas de ${s.autor} sobre ${s.paciente}`, body: `Acceso vigente hasta el ${until}.` });
        await this.notices.notify(db, [s.author_id], { kind: 'SHARE_APPROVED', link: LINK,
          title: `Dirección aprobó compartir tus notas de ${s.paciente} con ${s.receptor}` });
      } else {
        await this.notices.notify(db, [s.author_id], { kind: 'SHARE_REJECTED', link: LINK,
          title: `Dirección no aprobó compartir tus notas de ${s.paciente} con ${s.receptor}`, body: reason });
      }
      return { ok: true };
    });
  }

  private async afterProposal(db: Db, actor: Actor, id: string) {
    const s = await this.load(db, id);
    await this.audit.log(db, { action: 'SHARE_PROPOSED', entityType: 'note_share', entityId: id, patientId: s.patient_id });
    await this.notices.notifyRole(db, 'DIRECCION', { kind: 'SHARE_PENDING', link: LINK,
      title: `${s.autor} propone compartir sus notas de ${s.paciente} con ${s.receptor}` }, actor.userId);
  }

  private async assertSelection(db: Db, patientId: string, scope: string, noteIds?: string[]) {
    if (scope !== 'SELECCION') return;
    const { rows: [r] } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM clinical_notes
        WHERE id = ANY($1::uuid[]) AND patient_id = $2 AND author_id = app_user_id() AND status = 'FIRMADA'`,
      [noteIds, patientId]);
    if (r.n !== new Set(noteIds).size) throw new BadRequestException('Solo puedes compartir tus notas firmadas de este paciente');
  }

  private expect(s: ShareRow, status: string, allowed: boolean, forbidden: string) {
    if (!allowed) throw new ForbiddenException(forbidden);
    if (s.status !== status) throw new BadRequestException(`La concesión está ${s.status.toLowerCase()}; ya no admite ese cambio`);
  }

  private async load(db: Db, id: string): Promise<ShareRow> {
    const { rows: [s] } = await db.query<ShareRow>(
      `SELECT s.id, s.patient_id, s.author_id, s.grantee_id, s.status, s.requested_by,
              concat_ws(' ', p.first_name, p.last_name) AS paciente,
              ${name('s.author_id')} AS autor, ${name('s.grantee_id')} AS receptor
         FROM note_shares s LEFT JOIN patients p ON p.id = s.patient_id WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Solicitud no encontrada');
    return s;
  }

  private async tz(db: Db) {
    return (await db.query<{ tz: string }>(`SELECT current_setting('TimeZone') AS tz`)).rows[0].tz;
  }
}

/** Nombre para mostrar de un profesional (el de su perfil, o su nombre completo). */
function name(col: string) {
  return `(SELECT coalesce(pp.display_name, u.full_name) FROM users u LEFT JOIN professional_profiles pp ON pp.user_id = u.id WHERE u.id = ${col})`;
}
