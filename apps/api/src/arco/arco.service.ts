import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AppointmentsService } from '../agenda/appointments.service';
import { PatientsService } from '../patients/patients.service';
import { addBusinessDays, businessDaysUntil } from '../common/business-days';
import type { Actor, RequestMeta } from '../common/actor';
import { createArcoSchema, executeArcoSchema, listArcoSchema, respondArcoSchema } from './arco.schemas';
import { accessReportPdf } from './arco-pdf';

type In<S extends z.ZodType> = z.infer<S>;

/** Plazos de la LFPDPPP en días hábiles (ver docs/arquitectura.md §15; confirmar con el asesor legal). */
export const RESPONSE_DAYS = 20;
export const EXECUTION_DAYS = 15;
/** NOM-004-SSA3-2012: el expediente se conserva al menos 5 años desde el último acto médico. */
export const RETENTION_YEARS = 5;

const RIGHT_LABEL: Record<string, string> = { ACCESO: 'Acceso', RECTIFICACION: 'Rectificación', CANCELACION: 'Cancelación', OPOSICION: 'Oposición' };

const LIST = `
  SELECT r.id, r.folio, r.patient_id, r.right_kind, r.requester_name, r.requester_relation, r.identity_document, r.channel, r.contact,
         r.description, r.received_on::text, r.response_due::text, r.status, r.decision, r.response, r.responded_at,
         r.execution_due::text, r.executed_at, r.execution_note, r.created_at,
         CASE WHEN p.id IS NULL THEN 'Expediente bloqueado' ELSE trim(concat_ws(' ', p.first_name, p.last_name, p.second_last_name)) END AS paciente,
         (p.id IS NULL OR p.blocked_at IS NOT NULL) AS bloqueado, p.no_automatic_messages AS sin_mensajes,
         cu.full_name AS registro, ru.full_name AS respondio, eu.full_name AS atendio
    FROM arco_requests r LEFT JOIN patients p ON p.id = r.patient_id
    JOIN users cu ON cu.id = r.created_by LEFT JOIN users ru ON ru.id = r.responded_by LEFT JOIN users eu ON eu.id = r.executed_by`;

@Injectable()
export class ArcoService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly notifications: NotificationsService,
    private readonly appointments: AppointmentsService, private readonly patients: PatientsService) {}

  private async today(db: Db) {
    return (await db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM clinics WHERE id = app_clinic_id()`)).rows[0].d as string;
  }

  private decorate(today: string) {
    return <T extends Record<string, any>>(r: T) => {
      const due = r.status === 'RECIBIDA' ? r.response_due : r.status === 'RESPONDIDA' && r.execution_due ? r.execution_due : null;
      return { ...r, nextDue: due, nextStep: r.status === 'RECIBIDA' ? 'RESPONDER' : due ? 'HACER_EFECTIVA' : null,
        daysLeft: due ? businessDaysUntil(today, due) : null };
    };
  }

  list(a: Actor, q: In<typeof listArcoSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(`${LIST}
        WHERE r.clinic_id = app_clinic_id() AND ($1 = 'todas' OR r.status <> 'ATENDIDA' AND NOT (r.status = 'RESPONDIDA' AND r.decision = 'IMPROCEDENTE'))
        ORDER BY r.status = 'ATENDIDA', r.received_on DESC, r.folio DESC LIMIT 300`, [q.status]);
      return rows.map(this.decorate(await this.today(db)));
    });
  }

  /**
   * Expedientes bloqueados por cancelación ARCO y su fecha de conservación (NOM-004).
   * Solo avisa: la supresión al vencer espera el procedimiento del asesor legal (pendientes.md L3).
   */
  retention(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const today = await this.today(db);
      const { rows } = await db.query<Record<string, any>>(`
        SELECT p.id, trim(concat_ws(' ', p.first_name, p.last_name, p.second_last_name)) AS paciente,
               p.blocked_at, p.retain_until::text, bu.full_name AS bloqueo,
               (SELECT r.folio FROM arco_requests r WHERE r.patient_id = p.id AND r.right_kind = 'CANCELACION'
                 ORDER BY r.executed_at DESC NULLS LAST LIMIT 1) AS folio
          FROM patients p LEFT JOIN users bu ON bu.id = p.blocked_by
         WHERE p.clinic_id = app_clinic_id() AND p.blocked_at IS NOT NULL
         ORDER BY p.retain_until NULLS LAST, p.blocked_at`);
      return rows.map((r) => ({ ...r,
        vencido: !!r.retain_until && r.retain_until <= today,
        diasRestantes: r.retain_until ? Math.round((Date.parse(r.retain_until) - Date.parse(today)) / 86_400_000) : null }));
    });
  }

  private async load(db: Db, id: string) {
    const { rows: [r] } = await db.query<Record<string, any>>(`${LIST} WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('Solicitud no encontrada');
    return this.decorate(await this.today(db))(r);
  }

  get(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, (db) => this.load(db, id));
  }

  create(a: Actor, b: In<typeof createArcoSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [p] } = await db.query(`SELECT id, blocked_at FROM patients WHERE id = $1 AND archived_at IS NULL`, [b.patientId]);
      if (!p) throw new NotFoundException('Paciente no encontrado');
      const today = await this.today(db);
      const received = b.receivedOn ?? today;
      if (received > today) throw new BadRequestException('La fecha de recepción no puede ser futura');
      const { rows: [r] } = await db.query(
        `INSERT INTO arco_requests (clinic_id, folio, patient_id, right_kind, requester_name, requester_relation, identity_document, channel,
                                    contact, description, received_on, response_due, created_by)
         VALUES (app_clinic_id(), next_folio('ARCO'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, app_user_id()) RETURNING id, folio`,
        [b.patientId, b.right, b.requesterName, b.requesterRelation, b.identityDocument, b.channel, b.contact ?? null, b.description,
          received, addBusinessDays(received, RESPONSE_DAYS)]);
      await this.audit.log(db, { action: 'ARCO_RECEIVED', entityType: 'arco_request', entityId: r.id, patientId: b.patientId,
        details: { folio: r.folio, derecho: b.right } });
      await this.notifications.notifyRole(db, 'DIRECCION', { kind: 'ARCO', title: `Solicitud ARCO ${r.folio}: ${RIGHT_LABEL[b.right]}`,
        body: `Responder a más tardar el ${addBusinessDays(received, RESPONSE_DAYS)}.`, link: `/arco?id=${r.id}` }, a.userId);
      return this.load(db, r.id);
    });
  }

  respond(a: Actor, id: string, b: In<typeof respondArcoSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const r = await this.load(db, id);
      if (r.status !== 'RECIBIDA') throw new ConflictException('La solicitud ya tiene respuesta');
      const proceeds = b.decision !== 'IMPROCEDENTE';
      await db.query(
        `UPDATE arco_requests SET status = 'RESPONDIDA', decision = $2, response = $3, responded_at = now(), responded_by = app_user_id(),
                execution_due = $4 WHERE id = $1`,
        [id, b.decision, b.response, proceeds ? addBusinessDays(await this.today(db), EXECUTION_DAYS) : null]);
      await this.audit.log(db, { action: 'ARCO_RESPONDED', entityType: 'arco_request', entityId: id, patientId: r.patient_id,
        details: { folio: r.folio, decision: b.decision } });
      return this.load(db, id);
    });
  }

  /** Hacer efectiva una solicitud procedente. Cancelación bloquea el expediente; oposición apaga los mensajes automáticos. */
  execute(a: Actor, id: string, b: In<typeof executeArcoSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const r = await this.load(db, id);
      if (r.status !== 'RESPONDIDA' || r.decision === 'IMPROCEDENTE') throw new ConflictException('Solo se hace efectiva una solicitud respondida como procedente');
      let effect: Record<string, unknown> = {};
      if (r.right_kind === 'CANCELACION') effect = await this.block(db, a, r.patient_id, r.folio);
      if (r.right_kind === 'OPOSICION') {
        await db.query(`UPDATE patients SET no_automatic_messages = true, updated_at = now() WHERE id = $1`, [r.patient_id]);
        effect = { mensajesAutomaticos: 'desactivados' };
      }
      await db.query(`UPDATE arco_requests SET status = 'ATENDIDA', executed_at = now(), executed_by = app_user_id(), execution_note = $2 WHERE id = $1`,
        [id, b.note]);
      await this.audit.log(db, { action: 'ARCO_EXECUTED', entityType: 'arco_request', entityId: id, patientId: r.patient_id,
        details: { folio: r.folio, derecho: r.right_kind, ...effect } });
      return this.load(db, id);
    });
  }

  private async block(db: Db, a: Actor, patientId: string, folio: string) {
    // Las citas pendientes se cancelan antes (el anticipo, si hubo, queda como saldo a favor).
    const { rows: future } = await db.query(
      `SELECT id FROM appointments WHERE patient_id = $1 AND status IN ('PROGRAMADA', 'CONFIRMADA') AND lower(period) > now()`, [patientId]);
    for (const f of future) {
      await this.appointments.changeStatusTx(db, a, f.id, 'CANCELO', `Cancelación de datos personales (ARCO ${folio})`, { keepDeposit: true });
    }
    const { rows: [p] } = await db.query(
      `UPDATE patients p SET blocked_at = now(), blocked_by = app_user_id(), block_reason = $2, updated_at = now(),
              retain_until = (coalesce(
                 (SELECT max((lower(x.period) AT TIME ZONE c.timezone)::date) FROM appointments x WHERE x.patient_id = p.id AND x.status = 'ASISTIO'),
                 (p.created_at AT TIME ZONE c.timezone)::date) + make_interval(years => $3))::date
         FROM clinics c WHERE c.id = p.clinic_id AND p.id = $1 RETURNING p.retain_until::text`,
      [patientId, `Solicitud ARCO ${folio}`, RETENTION_YEARS]);
    return { citasCanceladas: future.length, conservarHasta: p.retain_until };
  }

  /** Informe para el derecho de acceso: los datos personales que la clínica trata del paciente. */
  accessReport(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const r = await this.load(db, id);
      if (r.right_kind !== 'ACCESO') throw new BadRequestException('El informe es para solicitudes de acceso');
      if (r.status === 'RECIBIDA' || r.decision === 'IMPROCEDENTE') throw new ConflictException('Primero responde la solicitud como procedente');
      const patient = await this.patients.loadForReport(db, r.patient_id);
      const q = async (sql: string) => (await db.query(sql, [r.patient_id])).rows;
      const [clinic] = await q(`SELECT name, legal_name, rfc, address, phone, email, timezone FROM clinics WHERE id = app_clinic_id() AND $1::uuid IS NOT NULL`);
      const data = {
        clinic, folio: r.folio, requester: r.requester_name, patient,
        appointments: await q(`SELECT lower(a.period) AS start, a.status, a.modality, st.name AS servicio, coalesce(pp.display_name, u.full_name) AS profesional
                                 FROM appointments a JOIN service_types st ON st.id = a.service_type_id JOIN users u ON u.id = a.professional_id
                                 LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
                                WHERE a.patient_id = $1 ORDER BY lower(a.period) DESC LIMIT 500`),
        payments: await q(`SELECT folio, received_at, amount, method, payer_name, voided_at IS NOT NULL AS anulado FROM payments WHERE patient_id = $1 ORDER BY received_at DESC LIMIT 500`),
        invoices: await q(`SELECT i.series || '-' || i.folio AS folio, i.issued_at AS created_at, i.receiver->>'rfc' AS receiver_rfc, i.receiver->>'name' AS receiver_name, i.total, i.status
                             FROM invoices i WHERE i.patient_id = $1 ORDER BY i.issued_at DESC LIMIT 200`),
        consents: await q(`SELECT title, signer_name, signed_at, revoked_at FROM consents WHERE patient_id = $1 ORDER BY signed_at DESC`),
        reminders: await q(`SELECT r.created_at, r.channel, r.recipient_name, r.status FROM reminders r JOIN appointments a ON a.id = r.appointment_id
                             WHERE a.patient_id = $1 ORDER BY r.created_at DESC LIMIT 200`),
      };
      await this.audit.log(db, { action: 'ARCO_ACCESS_REPORT', entityType: 'arco_request', entityId: id, patientId: r.patient_id, details: { folio: r.folio } });
      return { filename: `${r.folio}-datos-personales.pdf`, pdf: await accessReportPdf(data) };
    });
  }
}
