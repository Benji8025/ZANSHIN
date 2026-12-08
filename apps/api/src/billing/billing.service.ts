import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import type { Actor, RequestMeta } from '../common/actor';
import { receiptPdf } from './receipt-pdf';
import {
  chargeSchema, closeCashSchema, discountSchema, openCashSchema, packageSchema, paymentSchema, rangeSchema, reasonSchema, settingsSchema,
} from './billing.schemas';

type In<S extends z.ZodType> = z.infer<S>;
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

/**
 * Cobros y caja (Fase 5a). Solo Recepción y Dirección (la base lo exige con RLS).
 * Los cargos de sesión los crea la base al marcar «Asistió»; la aplicación de pagos
 * a cargos también la hace la base (FIFO), así que aquí solo se registra y se consulta.
 */
@Injectable()
export class BillingService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  // --- Estado de cuenta ------------------------------------------------
  account(a: Actor, patientId: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const patient = await this.patient(db, patientId);
      const { rows: charges } = await db.query(
        `SELECT c.id, c.kind, c.description, c.service_date, c.amount, c.discount, c.discount_reason, c.auto,
                c.appointment_id, c.package_id, c.covered_by_package_id, c.created_at, c.cancelled_at, c.cancel_reason,
                coalesce(pp.display_name, u.full_name) AS profesional,
                coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.charge_id = c.id), 0) AS paid
           FROM charges c
           LEFT JOIN users u ON u.id = c.professional_id
           LEFT JOIN professional_profiles pp ON pp.user_id = c.professional_id
          WHERE c.patient_id = $1 ORDER BY c.service_date DESC, c.created_at DESC`, [patientId]);
      const { rows: payments } = await db.query(
        `SELECT p.id, p.folio, p.amount, p.method, p.reference, p.payer_name, p.notes, p.received_at, p.voided_at, p.void_reason,
                u.full_name AS recibio,
                coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.payment_id = p.id), 0) AS applied
           FROM payments p JOIN users u ON u.id = p.received_by
          WHERE p.patient_id = $1 ORDER BY p.received_at DESC`, [patientId]);
      const { rows: packages } = await db.query(
        `SELECT k.id, k.name, k.discipline, k.service_type_id, st.name AS servicio, k.sessions_total, k.price, k.expires_on,
                k.created_at, k.cancelled_at, k.cancel_reason,
                (SELECT count(*)::int FROM charges c WHERE c.covered_by_package_id = k.id AND c.cancelled_at IS NULL) AS used
           FROM patient_packages k LEFT JOIN service_types st ON st.id = k.service_type_id
          WHERE k.patient_id = $1 ORDER BY k.created_at DESC`, [patientId]);
      const { rows: unbilled } = await this.unbilledQuery(db, 'a.patient_id = $1', [patientId]);

      const totalCharges = charges.filter((c) => !c.cancelled_at).reduce((s, c) => s + n(c.amount) - n(c.discount), 0);
      const totalPayments = payments.filter((p) => !p.voided_at).reduce((s, p) => s + n(p.amount), 0);
      const balance = n(totalCharges - totalPayments);
      await this.audit.log(db, { action: 'VIEW', entityType: 'account', entityId: patientId, patientId, accessBasis: 'CAJA' });
      return {
        patient,
        balance,                                   // > 0: adeuda; < 0: saldo a favor
        charges: charges.map((c) => ({ ...c, amount: n(c.amount), discount: n(c.discount), paid: n(c.paid),
          pending: c.cancelled_at ? 0 : n(n(c.amount) - n(c.discount) - n(c.paid)) })),
        payments: payments.map((p) => ({ ...p, amount: n(p.amount), applied: n(p.applied) })),
        packages: packages.map((k) => ({ ...k, price: n(k.price), remaining: k.cancelled_at ? 0 : k.sessions_total - k.used,
          expired: !!k.expires_on && k.expires_on < patient.today })),
        unbilled,
      };
    });
  }

  // --- Cargos ----------------------------------------------------------
  addCharge(a: Actor, patientId: string, b: In<typeof chargeSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      await this.patient(db, patientId);
      let professional: string | null = null, service: string | null = null, date = b.serviceDate ?? null;
      if (b.appointmentId) {
        const { rows: [ap] } = await db.query(
          `SELECT a.professional_id, a.service_type_id, a.status, (lower(a.period) AT TIME ZONE cl.timezone)::date::text AS fecha
             FROM appointments a JOIN clinics cl ON cl.id = a.clinic_id WHERE a.id = $1 AND a.patient_id = $2`,
          [b.appointmentId, patientId]);
        if (!ap) throw new NotFoundException('Cita no encontrada');
        if (ap.status !== 'ASISTIO' && ap.status !== 'NO_ASISTIO') {
          throw new BadRequestException('Solo se cobran citas marcadas como «Asistió» o «No asistió»');
        }
        professional = ap.professional_id; service = ap.service_type_id; date = ap.fecha;
      }
      const { rows: [c] } = await db.query(
        `INSERT INTO charges (clinic_id, patient_id, kind, description, service_date, appointment_id, professional_id, service_type_id, amount, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, coalesce($4::date, current_date), $5, $6, $7, $8, app_user_id()) RETURNING id`,
        [patientId, b.appointmentId ? 'SESION' : 'OTRO', b.description, date, b.appointmentId ?? null, professional, service, b.amount]);
      await this.audit.log(db, { action: 'CHARGE_CREATED', entityType: 'charge', entityId: c.id, patientId,
        details: { amount: b.amount, appointment: b.appointmentId ?? null } });
      return { id: c.id };
    });
  }

  discount(a: Actor, chargeId: string, b: In<typeof discountSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const c = await this.charge(db, chargeId);
      if (c.cancelled_at) throw new ConflictException('El cargo está cancelado');
      const total = n(n(c.discount) + b.amount);
      if (total > n(c.amount)) throw new BadRequestException(`El descuento no puede pasar del monto del cargo ($${n(c.amount)})`);
      const reason = c.discount_reason ? `${c.discount_reason} · ${b.reason}`.slice(0, 300) : b.reason;
      await db.query(`UPDATE charges SET discount = $2, discount_reason = $3 WHERE id = $1`, [chargeId, total, reason]);
      await this.audit.log(db, { action: 'CHARGE_DISCOUNTED', entityType: 'charge', entityId: chargeId, patientId: c.patient_id,
        details: { amount: b.amount } });
      return { ok: true };
    });
  }

  cancelCharge(a: Actor, chargeId: string, b: In<typeof reasonSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const c = await this.charge(db, chargeId);
      if (c.cancelled_at) throw new ConflictException('El cargo ya está cancelado');
      if (c.kind === 'PAQUETE') throw new BadRequestException('Un paquete se cancela desde el paquete');
      await db.query(`UPDATE charges SET cancelled_at = now(), cancelled_by = app_user_id(), cancel_reason = $2 WHERE id = $1`, [chargeId, b.reason]);
      await this.audit.log(db, { action: 'CHARGE_CANCELLED', entityType: 'charge', entityId: chargeId, patientId: c.patient_id });
      return { ok: true };
    });
  }

  // --- Paquetes --------------------------------------------------------
  addPackage(a: Actor, patientId: string, b: In<typeof packageSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const p = await this.patient(db, patientId);
      if (b.expiresOn && b.expiresOn < p.today) throw new BadRequestException('La vigencia ya pasó');
      if (b.serviceTypeId) {
        const { rows: [st] } = await db.query(`SELECT discipline FROM service_types WHERE id = $1 AND active`, [b.serviceTypeId]);
        if (!st) throw new NotFoundException('Servicio no encontrado');
        if (st.discipline !== b.discipline) throw new BadRequestException('El servicio no es de esa disciplina');
      }
      const { rows: [k] } = await db.query(
        `INSERT INTO patient_packages (clinic_id, patient_id, name, discipline, service_type_id, sessions_total, price, expires_on, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, app_user_id()) RETURNING id`,
        [patientId, b.name, b.discipline, b.serviceTypeId ?? null, b.sessionsTotal, b.price, b.expiresOn ?? null]);
      await db.query(
        `INSERT INTO charges (clinic_id, patient_id, kind, description, service_date, package_id, amount, created_by)
         VALUES (app_clinic_id(), $1, 'PAQUETE', $2, current_date, $3, $4, app_user_id())`,
        [patientId, `${/^paquete/i.test(b.name) ? '' : 'Paquete: '}${b.name} (${b.sessionsTotal} sesiones)`.slice(0, 200), k.id, b.price]);
      await this.audit.log(db, { action: 'PACKAGE_SOLD', entityType: 'package', entityId: k.id, patientId,
        details: { sessions: b.sessionsTotal, price: b.price } });
      return { id: k.id };
    });
  }

  /** Solo se cancela un paquete sin sesiones usadas: así nunca queda una sesión cubierta por un paquete que no se cobró. */
  cancelPackage(a: Actor, packageId: string, b: In<typeof reasonSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [k] } = await db.query(
        `SELECT k.patient_id, k.cancelled_at,
                (SELECT count(*)::int FROM charges c WHERE c.covered_by_package_id = k.id AND c.cancelled_at IS NULL) AS used
           FROM patient_packages k WHERE k.id = $1`, [packageId]);
      if (!k) throw new NotFoundException('Paquete no encontrado');
      if (k.cancelled_at) throw new ConflictException('El paquete ya está cancelado');
      if (k.used > 0) throw new ConflictException(`El paquete ya cubrió ${k.used} sesión(es); no se puede cancelar. Si hace falta, aplica un descuento al cargo del paquete.`);
      await db.query(`UPDATE patient_packages SET cancelled_at = now(), cancelled_by = app_user_id(), cancel_reason = $2 WHERE id = $1`, [packageId, b.reason]);
      await db.query(`UPDATE charges SET cancelled_at = now(), cancelled_by = app_user_id(), cancel_reason = $2
                       WHERE package_id = $1 AND cancelled_at IS NULL`, [packageId, `Paquete cancelado: ${b.reason}`.slice(0, 500)]);
      await this.audit.log(db, { action: 'PACKAGE_CANCELLED', entityType: 'package', entityId: packageId, patientId: k.patient_id });
      return { ok: true };
    });
  }

  // --- Pagos -----------------------------------------------------------
  pay(a: Actor, patientId: string, b: In<typeof paymentSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      await this.patient(db, patientId);
      let cash: string | null = null;
      if (b.method === 'EFECTIVO') {
        const { rows: [s] } = await db.query(`SELECT id FROM cash_sessions WHERE clinic_id = app_clinic_id() AND closed_at IS NULL`);
        if (!s) throw new ConflictException('Para recibir efectivo primero abre la caja');
        cash = s.id;
      }
      if (b.appointmentId) {
        const { rows: [ap] } = await db.query(`SELECT patient_id, status FROM appointments WHERE id = $1`, [b.appointmentId]);
        if (!ap || ap.patient_id !== patientId) throw new BadRequestException('La cita no es de este paciente');
        if (!['PROGRAMADA', 'CONFIRMADA', 'ASISTIO'].includes(ap.status)) throw new ConflictException('La cita ya no está activa; registra el pago sin ligarlo a ella');
      }
      const { rows: [p] } = await db.query(
        `INSERT INTO payments (clinic_id, patient_id, folio, amount, method, reference, payer_name, notes, cash_session_id, received_by, appointment_id)
         VALUES (app_clinic_id(), $1, next_folio('REC'), $2, $3, $4, $5, $6, $7, app_user_id(), $8) RETURNING id, folio`,
        [patientId, b.amount, b.method, b.reference ?? null, b.payerName ?? null, b.notes ?? null, cash, b.appointmentId ?? null]);
      await this.audit.log(db, { action: 'PAYMENT_RECEIVED', entityType: 'payment', entityId: p.id, patientId,
        details: { folio: p.folio, amount: b.amount, method: b.method, ...(b.appointmentId ? { anticipoDeCita: b.appointmentId } : {}) } });
      return { id: p.id, folio: p.folio };
    });
  }

  voidPayment(a: Actor, paymentId: string, b: In<typeof reasonSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [p] } = await db.query(
        `SELECT p.patient_id, p.folio, p.voided_at, p.method, s.closed_at AS cash_closed
           FROM payments p LEFT JOIN cash_sessions s ON s.id = p.cash_session_id WHERE p.id = $1`, [paymentId]);
      if (!p) throw new NotFoundException('Pago no encontrado');
      if (p.voided_at) throw new ConflictException('El pago ya está anulado');
      // Anular efectivo de una caja ya cortada descuadraría un corte cerrado.
      if (p.method === 'EFECTIVO' && p.cash_closed) {
        throw new ConflictException('Ese efectivo pertenece a una caja ya cerrada; corrígelo con un cargo o un descuento');
      }
      await db.query(`UPDATE payments SET voided_at = now(), voided_by = app_user_id(), void_reason = $2 WHERE id = $1`, [paymentId, b.reason]);
      await this.audit.log(db, { action: 'PAYMENT_VOIDED', entityType: 'payment', entityId: paymentId, patientId: p.patient_id,
        details: { folio: p.folio } });
      return { ok: true };
    });
  }

  receipt(a: Actor, paymentId: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [p] } = await db.query(
        `SELECT p.*, u.full_name AS recibio, concat_ws(' ', pt.first_name, pt.last_name, pt.second_last_name) AS paciente,
                cl.name AS clinic_name, cl.legal_name, cl.rfc, cl.address, cl.phone, cl.email, cl.timezone
           FROM payments p JOIN users u ON u.id = p.received_by JOIN patients pt ON pt.id = p.patient_id
           JOIN clinics cl ON cl.id = p.clinic_id WHERE p.id = $1`, [paymentId]);
      if (!p) throw new NotFoundException('Pago no encontrado');
      const { rows: applied } = await db.query(
        `SELECT c.description, c.service_date, x.amount FROM payment_allocations x JOIN charges c ON c.id = x.charge_id
          WHERE x.payment_id = $1 ORDER BY c.service_date, c.created_at`, [paymentId]);
      const buffer = await receiptPdf({
        clinic: { name: p.clinic_name, legalName: p.legal_name ?? undefined, rfc: p.rfc ?? undefined, address: p.address ?? undefined,
          phone: p.phone ?? undefined, email: p.email ?? undefined },
        folio: p.folio, receivedAt: p.received_at.toISOString(), patient: p.paciente, payer: p.payer_name ?? undefined,
        amount: n(p.amount), method: p.method, reference: p.reference ?? undefined, receivedBy: p.recibio,
        applied: applied.map((x) => ({ description: x.description, date: x.service_date, amount: n(x.amount) })),
        voided: p.voided_at ? { at: p.voided_at.toISOString(), reason: p.void_reason } : undefined,
      }, p.timezone);
      await this.audit.log(db, { action: 'RECEIPT_PRINTED', entityType: 'payment', entityId: paymentId, patientId: p.patient_id });
      return { filename: `Recibo ${p.folio}.pdf`, buffer };
    });
  }

  // --- Caja ------------------------------------------------------------
  currentCash(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [s] } = await db.query(
        `SELECT s.id, s.opened_at, s.opening_amount, u.full_name AS abrio FROM cash_sessions s JOIN users u ON u.id = s.opened_by
          WHERE s.clinic_id = app_clinic_id() AND s.closed_at IS NULL`);
      if (!s) return { open: null };
      return { open: await this.sessionSummary(db, s) };
    });
  }

  openCash(a: Actor, b: In<typeof openCashSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [s] } = await db.query(
        `INSERT INTO cash_sessions (clinic_id, opened_by, opening_amount) VALUES (app_clinic_id(), app_user_id(), $1) RETURNING id`,
        [b.openingAmount]);
      await this.audit.log(db, { action: 'CASH_OPENED', entityType: 'cash_session', entityId: s.id, details: { opening: b.openingAmount } });
      return { id: s.id };
    });
  }

  closeCash(a: Actor, b: In<typeof closeCashSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [s] } = await db.query(
        `SELECT s.id, s.opened_at, s.opening_amount FROM cash_sessions s WHERE s.clinic_id = app_clinic_id() AND s.closed_at IS NULL FOR UPDATE`);
      if (!s) throw new ConflictException('No hay caja abierta');
      const expected = await this.expectedCash(db, s.id, s.opening_amount);
      const difference = n(b.countedAmount - expected);
      if (difference !== 0 && !b.notes) throw new BadRequestException(`Hay una diferencia de $${difference.toFixed(2)}: explica el motivo en las notas`);
      await db.query(
        `UPDATE cash_sessions SET closed_at = now(), closed_by = app_user_id(), expected_amount = $2, counted_amount = $3, close_notes = $4
          WHERE id = $1`, [s.id, expected, b.countedAmount, b.notes ?? null]);
      await this.audit.log(db, { action: 'CASH_CLOSED', entityType: 'cash_session', entityId: s.id,
        details: { expected, counted: b.countedAmount, difference } });
      return { id: s.id, expected, counted: b.countedAmount, difference };
    });
  }

  cashHistory(a: Actor, q: In<typeof rangeSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(
        `SELECT s.id, s.opened_at, s.closed_at, s.opening_amount, s.expected_amount, s.counted_amount, s.close_notes,
                uo.full_name AS abrio, uc.full_name AS cerro
           FROM cash_sessions s JOIN users uo ON uo.id = s.opened_by LEFT JOIN users uc ON uc.id = s.closed_by
          WHERE s.clinic_id = app_clinic_id() AND s.closed_at IS NOT NULL
            AND s.opened_at::date >= coalesce($1::date, current_date - 30) AND s.opened_at::date <= coalesce($2::date, current_date)
          ORDER BY s.opened_at DESC LIMIT 200`, [q.from ?? null, q.to ?? null]);
      return rows.map((r) => ({ ...r, opening_amount: n(r.opening_amount), expected_amount: n(r.expected_amount),
        counted_amount: n(r.counted_amount), difference: n(n(r.counted_amount) - n(r.expected_amount)) }));
    });
  }

  /** Corte de una caja: lo recibido en el turno por forma de pago y el efectivo esperado. */
  cashSession(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [s] } = await db.query(
        `SELECT s.id, s.opened_at, s.closed_at, s.opening_amount, s.expected_amount, s.counted_amount, s.close_notes,
                uo.full_name AS abrio, uc.full_name AS cerro
           FROM cash_sessions s JOIN users uo ON uo.id = s.opened_by LEFT JOIN users uc ON uc.id = s.closed_by WHERE s.id = $1`, [id]);
      if (!s) throw new NotFoundException('Caja no encontrada');
      return this.sessionSummary(db, s);
    });
  }

  // --- Pendientes de cobro ---------------------------------------------
  /** Lo que Recepción tiene que resolver: pacientes con adeudo y asistencias sin cargo (servicio sin precio). */
  pending(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: debtors } = await db.query(
        `WITH ch AS (SELECT patient_id, sum(amount - discount) AS t
                       FROM charges WHERE clinic_id = app_clinic_id() AND cancelled_at IS NULL GROUP BY patient_id),
              py AS (SELECT patient_id, sum(amount) AS t FROM payments WHERE clinic_id = app_clinic_id() AND voided_at IS NULL GROUP BY patient_id)
         SELECT p.id AS patient_id, concat_ws(' ', p.first_name, p.last_name, p.second_last_name) AS paciente, p.phone,
                ch.t - coalesce(py.t, 0) AS balance,
                (SELECT min(c.service_date) FROM charges c WHERE c.patient_id = p.id AND c.cancelled_at IS NULL
                    AND c.amount - c.discount > coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.charge_id = c.id), 0)) AS desde
           FROM ch JOIN patients p ON p.id = ch.patient_id LEFT JOIN py ON py.patient_id = ch.patient_id
          WHERE ch.t - coalesce(py.t, 0) > 0 ORDER BY desde NULLS LAST, paciente`);
      const { rows: unbilled } = await this.unbilledQuery(db, 'true', []);
      return { debtors: debtors.map((d) => ({ ...d, balance: n(d.balance) })), unbilled };
    });
  }

  // --- Configuración ---------------------------------------------------
  settings(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, (db) => this.readSettings(db));
  }

  updateSettings(a: Actor, b: In<typeof settingsSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      await db.query(
        `UPDATE clinics SET no_show_fee_pct = $1, deposit_pct = coalesce($2, deposit_pct),
                payment_instructions = CASE WHEN $3::text IS NULL THEN payment_instructions ELSE nullif($3, '') END,
                cancel_notice_hours = coalesce($4, cancel_notice_hours)
          WHERE id = app_clinic_id()`, [b.noShowFeePct, b.depositPct ?? null, b.paymentInstructions ?? null, b.cancelNoticeHours ?? null]);
      await this.audit.log(db, { action: 'BILLING_SETTINGS_UPDATED', entityType: 'clinic', entityId: a.clinicId,
        details: { noShowFeePct: b.noShowFeePct, depositPct: b.depositPct, cancelNoticeHours: b.cancelNoticeHours, instrucciones: b.paymentInstructions !== undefined } });
      return this.readSettings(db);
    });
  }

  private async readSettings(db: Db) {
    const { rows: [c] } = await db.query(
      `SELECT no_show_fee_pct, deposit_pct, payment_instructions, cancel_notice_hours FROM clinics WHERE id = app_clinic_id()`);
    return { noShowFeePct: c.no_show_fee_pct, depositPct: c.deposit_pct, paymentInstructions: c.payment_instructions ?? '', cancelNoticeHours: c.cancel_notice_hours };
  }

  /** Citas próximas (hoy en adelante, N días) cuyo anticipo no está completo. */
  depositsPending(a: Actor, days: number, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(
        `SELECT a.id AS appointment_id, a.patient_id, concat_ws(' ', p.first_name, p.last_name) AS paciente, p.phone,
                lower(a.period) AS starts_at, a.status, st.name AS servicio, coalesce(pp.display_name, u.full_name) AS profesional,
                d.required, d.paid
           FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN service_types st ON st.id = a.service_type_id
           JOIN users u ON u.id = a.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
           CROSS JOIN LATERAL appointment_deposit(a.id) d
          WHERE a.clinic_id = app_clinic_id() AND a.status IN ('PROGRAMADA', 'CONFIRMADA')
            AND lower(a.period) >= now() AND lower(a.period) < now() + make_interval(days => $1)
            AND d.required > d.paid
          ORDER BY lower(a.period) LIMIT 200`, [days]);
      return rows.map((r) => ({ ...r, required: n(r.required), paid: n(r.paid), missing: n(r.required) - n(r.paid) }));
    });
  }

  // --- Internos --------------------------------------------------------
  private async patient(db: Db, patientId: string) {
    const { rows: [p] } = await db.query(
      `SELECT id, concat_ws(' ', first_name, last_name, second_last_name) AS nombre, current_date::text AS today
         FROM patients WHERE id = $1`, [patientId]);
    if (!p) throw new NotFoundException('Paciente no encontrado');
    return p as { id: string; nombre: string; today: string };
  }

  private async charge(db: Db, id: string) {
    const { rows: [c] } = await db.query(`SELECT * FROM charges WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Cargo no encontrado');
    return c;
  }

  /** Asistencias de los últimos 90 días sin cargo vigente (servicio sin precio o cargo cancelado a mano). */
  private unbilledQuery(db: Db, where: string, params: unknown[]) {
    return db.query(
      `SELECT a.id AS appointment_id, a.patient_id, concat_ws(' ', p.first_name, p.last_name) AS paciente, lower(a.period) AS starts_at,
              st.name AS servicio, coalesce(pp.display_name, u.full_name) AS profesional
         FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN service_types st ON st.id = a.service_type_id
         JOIN users u ON u.id = a.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
        WHERE a.clinic_id = app_clinic_id() AND a.status = 'ASISTIO' AND lower(a.period) >= now() - interval '90 days'
          AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.appointment_id = a.id AND c.cancelled_at IS NULL)
          AND ${where}
        ORDER BY lower(a.period) DESC LIMIT 200`, params);
  }

  private async expectedCash(db: Db, sessionId: string, opening: unknown) {
    const { rows: [r] } = await db.query(
      `SELECT coalesce(sum(amount), 0) AS t FROM payments WHERE cash_session_id = $1 AND voided_at IS NULL`, [sessionId]);
    return n(n(opening) + n(r.t));
  }

  private async sessionSummary(db: Db, s: Record<string, any>) {
    const until = s.closed_at ?? new Date();
    // Todo lo recibido durante el turno, por forma de pago (el efectivo es el de esta caja).
    const { rows: byMethod } = await db.query(
      `SELECT method, count(*)::int AS count, sum(amount) AS total FROM payments
        WHERE clinic_id = app_clinic_id() AND voided_at IS NULL
          AND (cash_session_id = $1 OR (method <> 'EFECTIVO' AND received_at >= $2 AND received_at <= $3))
        GROUP BY method ORDER BY method`, [s.id, s.opened_at, until]);
    const { rows: payments } = await db.query(
      `SELECT p.id, p.folio, p.amount, p.method, p.reference, p.received_at, p.voided_at, p.patient_id,
              concat_ws(' ', pt.first_name, pt.last_name) AS paciente, u.full_name AS recibio
         FROM payments p JOIN patients pt ON pt.id = p.patient_id JOIN users u ON u.id = p.received_by
        WHERE p.clinic_id = app_clinic_id()
          AND (p.cash_session_id = $1 OR (p.method <> 'EFECTIVO' AND p.received_at >= $2 AND p.received_at <= $3))
        ORDER BY p.received_at DESC`, [s.id, s.opened_at, until]);
    const expected = s.closed_at ? n(s.expected_amount) : await this.expectedCash(db, s.id, s.opening_amount);
    return {
      ...s, opening_amount: n(s.opening_amount), expected_amount: expected,
      counted_amount: s.counted_amount == null ? null : n(s.counted_amount),
      difference: s.counted_amount == null ? null : n(n(s.counted_amount) - expected),
      byMethod: byMethod.map((r) => ({ ...r, total: n(r.total) })),
      payments: payments.map((p) => ({ ...p, amount: n(p.amount) })),
    };
  }
}
