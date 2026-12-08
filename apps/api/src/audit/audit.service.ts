import { Injectable } from '@nestjs/common';
import type { Db } from '../db/db.service';

export interface AuditEntry {
  action: string;              // VIEW, LOGIN, LOGIN_FAILED, USER_CREATED, ...
  entityType: string;
  entityId?: string | null;
  patientId?: string | null;
  accessBasis?: string | null; // PROPIO, EQUIPO_TRATANTE, CONCESION:<id>, DIRECCION
  details?: Record<string, unknown>;
  /** Solo si aún no hay contexto de usuario en la transacción (p. ej. login). */
  clinicId?: string;
  actorId?: string;
}

/**
 * Escribe en la bitácora DENTRO de la transacción del negocio: si la
 * operación falla, su registro también se revierte, y viceversa.
 * Nunca pongas contenido clínico en `details`.
 */
@Injectable()
export class AuditService {
  async log(db: Db, e: AuditEntry): Promise<void> {
    await db.query(
      `SELECT audit.write(p_action => $1, p_entity_type => $2, p_entity_id => $3, p_patient_id => $4,
                          p_access_basis => $5, p_details => $6, p_clinic_id => $7, p_actor => $8)`,
      [e.action, e.entityType, e.entityId ?? null, e.patientId ?? null, e.accessBasis ?? null,
       JSON.stringify(e.details ?? {}), e.clinicId ?? null, e.actorId ?? null],
    );
  }
}
