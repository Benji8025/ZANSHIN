import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { AuditService } from './audit.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const query = z.object({
  patientId: z.uuid().optional(),
  actorId: z.uuid().optional(),
  action: z.string().max(60).optional(),
  entityType: z.string().max(60).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  before: z.coerce.number().int().positive().optional(),   // paginación por id
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@Controller('audit')
@RequirePermissions('audit:read')
export class AuditController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Get()
  list(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta, @Query(new ZodPipe(query)) q: z.infer<typeof query>) {
    return this.db.asActor(actor, meta, async (db) => {
      // RLS ya restringe a Dirección de la clínica; los filtros solo acotan.
      const { rows } = await db.query(
        `SELECT a.id, a.occurred_at, a.actor_user_id, u.full_name AS actor_name, a.actor_roles,
                a.action, a.entity_type, a.entity_id, a.patient_id, a.access_basis,
                host(a.ip) AS ip, a.details
           FROM audit.audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
          WHERE ($1::uuid IS NULL OR a.patient_id = $1)
            AND ($2::uuid IS NULL OR a.actor_user_id = $2)
            AND ($3::text IS NULL OR a.action = $3)
            AND ($4::text IS NULL OR a.entity_type = $4)
            AND ($5::timestamptz IS NULL OR a.occurred_at >= $5)
            AND ($6::timestamptz IS NULL OR a.occurred_at < $6)
            AND ($7::bigint IS NULL OR a.id < $7)
          ORDER BY a.id DESC LIMIT $8`,
        [q.patientId ?? null, q.actorId ?? null, q.action ?? null, q.entityType ?? null,
         q.from ?? null, q.to ?? null, q.before ?? null, q.limit],
      );
      // Consultar la bitácora también queda registrado.
      await this.audit.log(db, { action: 'VIEW', entityType: 'audit_log', accessBasis: 'DIRECCION',
        details: { filtros: Object.keys(q).filter((k) => k !== 'limit' && (q as any)[k] != null) } });
      return { items: rows, nextBefore: rows.length === q.limit ? rows[rows.length - 1].id : null };
    });
  }

  @Get('verify')
  verify(@CurrentActor() actor: Actor, @Meta() meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query('SELECT audit.verify_chain($1) AS broken', [actor.clinicId]);
      return { integra: r.broken === null, primerRegistroAlterado: r.broken };
    });
  }
}
