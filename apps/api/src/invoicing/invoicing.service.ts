import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { MessagingService } from '../messaging/messaging.service';
import type { Actor, RequestMeta } from '../common/actor';
import { CfdiDraft, DraftItem, Party, Receiver, globalItem, serviceItem } from './cfdi';
import { PacService } from './pac.service';
import { invoicePdf } from './invoice-pdf';
import { PAYMENT_FORM, PUBLIC_RFC, receiverProblems, REGIMES, splitTax } from './sat';
import {
  cancelSchema, emailSchema, issueSchema, listSchema, periodSchema, replaceSchema, settingsSchema, taxProfileSchema,
} from './invoicing.schemas';

type In<S extends z.ZodType> = z.infer<S>;
type Tax = 'IVA16' | 'EXENTO';
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

interface Emitter extends Party { series: string; globalSeries: string; defaultProductKey: string | null; defaultTax: Tax; timezone: string; clinicName: string }

/**
 * Facturación CFDI 4.0 (Fase 5d). Se factura lo cobrado:
 *  - Factura a nombre del paciente (o de quien él indique) por un pago ya aplicado a cargos.
 *  - Factura global mensual a público en general con los pagos que nadie pidió facturar.
 * Un pago solo puede estar en una factura vigente; para anular un pago facturado hay que cancelar la factura.
 * El timbrado ocurre dentro de la transacción: si algo falla después de timbrar, el PAC tiene un CFDI
 * que la base no registró (raro, pero hay que revisarlo en el portal del PAC).
 */
@Injectable()
export class InvoicingService {
  private readonly logger = new Logger('Facturación');
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly pac: PacService,
    private readonly messaging: MessagingService,
  ) {}

  // --- Configuración ---------------------------------------------------
  settings(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [c] } = await db.query(
        `SELECT legal_name, rfc, tax_regime, tax_zip, invoice_series, global_series, default_product_key, default_tax FROM clinics WHERE id = app_clinic_id()`);
      return { legalName: c.legal_name, rfc: c.rfc, taxRegime: c.tax_regime, taxZip: c.tax_zip, invoiceSeries: c.invoice_series,
        globalSeries: c.global_series, defaultProductKey: c.default_product_key, defaultTax: c.default_tax,
        mode: this.pac.mode, sandbox: this.pac.sandbox, ready: !!(c.legal_name && c.rfc && c.tax_regime && c.tax_zip && c.default_product_key) };
    });
  }

  updateSettings(a: Actor, b: In<typeof settingsSchema>, m: RequestMeta) {
    const regime = REGIMES[b.taxRegime];
    if (!regime || (b.rfc.length === 12 && !regime.pm) || (b.rfc.length === 13 && !regime.pf)) {
      throw new BadRequestException('El régimen fiscal no corresponde al tipo de RFC de la clínica');
    }
    return this.db.asActor(a, m, async (db) => {
      await db.query(
        `UPDATE clinics SET legal_name = $1, rfc = $2, tax_regime = $3, tax_zip = $4, invoice_series = $5, global_series = $6,
                default_product_key = $7, default_tax = $8 WHERE id = app_clinic_id()`,
        [b.legalName, b.rfc, b.taxRegime, b.taxZip, b.invoiceSeries, b.globalSeries, b.defaultProductKey, b.defaultTax]);
      await this.audit.log(db, { action: 'INVOICING_SETTINGS_UPDATED', entityType: 'clinic', entityId: a.clinicId, details: { ...b } });
      return { ok: true };
    });
  }

  // --- Datos fiscales del paciente -------------------------------------
  addProfile(a: Actor, patientId: string, b: In<typeof taxProfileSchema>, m: RequestMeta) {
    const problems = receiverProblems({ rfc: b.rfc, taxRegime: b.taxRegime, cfdiUse: b.cfdiUse });
    if (problems.length) throw new BadRequestException(problems.join('. '));
    return this.db.asActor(a, m, async (db) => {
      await this.patientExists(db, patientId);
      const dup = await db.query(
        `SELECT 1 FROM patient_tax_profiles WHERE patient_id = $1 AND archived_at IS NULL AND rfc = $2 AND tax_regime = $3 AND zip = $4 AND cfdi_use = $5`,
        [patientId, b.rfc, b.taxRegime, b.zip, b.cfdiUse]);
      if (dup.rowCount) throw new ConflictException('Esos datos fiscales ya están capturados');
      const { rows: [r] } = await db.query(
        `INSERT INTO patient_tax_profiles (clinic_id, patient_id, rfc, legal_name, tax_regime, zip, cfdi_use, email, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, app_user_id()) RETURNING id`,
        [patientId, b.rfc, b.legalName, b.taxRegime, b.zip, b.cfdiUse, b.email ?? null]);
      await this.audit.log(db, { action: 'TAX_PROFILE_CREATED', entityType: 'tax_profile', entityId: r.id, patientId, details: { rfc: b.rfc } });
      return { id: r.id };
    });
  }

  archiveProfile(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(
        `UPDATE patient_tax_profiles SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING patient_id`, [id]);
      if (!r) throw new NotFoundException('Datos fiscales no encontrados');
      await this.audit.log(db, { action: 'TAX_PROFILE_ARCHIVED', entityType: 'tax_profile', entityId: id, patientId: r.patient_id });
      return { ok: true };
    });
  }

  /** Todo lo de facturación de un paciente: datos fiscales, facturas y qué pagos se pueden facturar. */
  patient(a: Actor, patientId: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      await this.patientExists(db, patientId);
      const { rows: profiles } = await db.query(
        `SELECT id, rfc, legal_name, tax_regime, zip, cfdi_use, email, created_at FROM patient_tax_profiles
          WHERE patient_id = $1 AND archived_at IS NULL ORDER BY created_at DESC`, [patientId]);
      const { rows: invoices } = await db.query(`${INVOICE_LIST} WHERE i.patient_id = $1 ORDER BY i.issued_at DESC`, [patientId]);
      const { rows: payments } = await db.query(
        `SELECT p.id, p.folio, p.amount, p.method, p.received_at,
                coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.payment_id = p.id), 0) AS applied,
                (SELECT i.kind || ':' || i.series || '-' || i.folio FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
                  WHERE it.payment_id = p.id AND it.active LIMIT 1) AS invoiced_in
           FROM payments p WHERE p.patient_id = $1 AND p.voided_at IS NULL ORDER BY p.received_at DESC`, [patientId]);
      return {
        profiles,
        invoices: invoices.map(money),
        payments: payments.map((p) => {
          const amount = n(p.amount), applied = n(p.applied);
          const blocker = p.invoiced_in ? `Ya está en la factura ${p.invoiced_in.split(':')[0] === 'GLOBAL' ? 'global ' : ''}${p.invoiced_in.split(':')[1]}`
            : !PAYMENT_FORM[p.method] ? 'Pago con forma «Otro»: no se puede facturar como pagado'
            : applied < amount ? `Tiene ${fmtMoney(amount - applied)} sin aplicar a cargos (anticipo): factúralo cuando se use`
            : null;
          return { id: p.id, folio: p.folio, amount, method: p.method, received_at: p.received_at, invoiceable: !blocker, blocker };
        }),
      };
    });
  }

  list(a: Actor, q: In<typeof listSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(
        `${INVOICE_LIST} WHERE i.issued_at::date >= coalesce($1::date, current_date - 31) AND i.issued_at::date <= coalesce($2::date, current_date)
          ORDER BY i.issued_at DESC LIMIT 500`, [q.from ?? null, q.to ?? null]);
      return rows.map(money);
    });
  }

  // --- Emisión ---------------------------------------------------------
  issue(a: Actor, paymentId: string, b: In<typeof issueSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      const { rows: [p] } = await db.query(
        `SELECT p.id, p.patient_id, p.folio, p.amount, p.method, p.voided_at,
                coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.payment_id = p.id), 0) AS applied
           FROM payments p WHERE p.id = $1 FOR UPDATE`, [paymentId]);
      if (!p) throw new NotFoundException('Pago no encontrado');
      if (p.voided_at) throw new ConflictException('El pago está anulado');
      const form = PAYMENT_FORM[p.method];
      if (!form) throw new ConflictException('Un pago con forma «Otro» no se puede facturar como pagado; consulta al contador');
      if (n(p.applied) !== n(p.amount)) {
        throw new ConflictException(`El pago tiene ${fmtMoney(n(p.amount) - n(p.applied))} sin aplicar a cargos (anticipo): factúralo cuando se use`);
      }
      await this.notInvoiced(db, [paymentId]);
      const receiver = await this.profile(db, b.taxProfileId, p.patient_id);
      const items = await this.paymentItems(db, paymentId, em);
      const inv = await this.stampAndSave(db, a, em, {
        kind: 'PACIENTE', patientId: p.patient_id, taxProfileId: b.taxProfileId, receiver, items, paymentForm: form,
      });
      await this.audit.log(db, { action: 'INVOICE_ISSUED', entityType: 'invoice', entityId: inv.id, patientId: p.patient_id,
        details: { folio: `${inv.series}-${inv.folio}`, uuid: inv.uuid, payment: p.folio, total: inv.total } });
      const emailed = b.sendEmail && receiver.email ? await this.sendEmail(db, inv.id, receiver.email, em.timezone) : false;
      return { id: inv.id, uuid: inv.uuid, folio: `${inv.series}-${inv.folio}`, total: inv.total, emailed };
    });
  }

  /** Pagos del mes que no tienen factura: lo que iría en la global. */
  globalPreview(a: Actor, q: In<typeof periodSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      const rows = await this.globalPayments(db, q, em.timezone);
      const lines = await this.globalItems(db, rows, em);
      const { rows: [existing] } = await db.query(
        `SELECT id, series || '-' || folio AS folio, status FROM invoices
          WHERE kind = 'GLOBAL' AND global_year = $1 AND global_month = $2 AND status <> 'CANCELADA'`, [q.year, q.month]);
      return {
        year: q.year, month: q.month, closed: this.monthClosed(q, em.timezone), existing: existing ?? null,
        payments: rows.map((r) => ({ id: r.id, folio: r.folio, received_at: r.received_at, amount: n(r.amount), method: r.method })),
        subtotal: n(lines.reduce((s, i) => s + i.subtotal, 0)), iva: n(lines.reduce((s, i) => s + i.iva, 0)), total: n(lines.reduce((s, i) => s + i.total, 0)),
      };
    });
  }

  issueGlobal(a: Actor, q: In<typeof periodSchema>, m: RequestMeta) {
    if (!a.roles.includes('DIRECCION')) throw new ForbiddenException('La factura global la emite Dirección');
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      if (!this.monthClosed(q, em.timezone)) throw new ConflictException('La factura global se emite cuando el mes ya terminó');
      const rows = await this.globalPayments(db, q, em.timezone, true);
      if (!rows.length) throw new ConflictException('No hay pagos sin facturar en ese mes');
      const items = await this.globalItems(db, rows, em);
      // Forma de pago: la del mayor importe del periodo (sin «Otro», que no tiene clave válida en PUE).
      const byForm = new Map<string, number>();
      for (const r of rows) { const f = PAYMENT_FORM[r.method]; if (f) byForm.set(f, (byForm.get(f) ?? 0) + n(r.amount)); }
      const paymentForm = [...byForm.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '01';
      const inv = await this.stampAndSave(db, a, em, {
        kind: 'GLOBAL', items, paymentForm, global: { periodicity: '04', month: q.month, year: q.year },
        receiver: { rfc: PUBLIC_RFC, name: 'PUBLICO EN GENERAL', regime: '616', zip: em.zip, use: 'S01' },
      });
      await this.audit.log(db, { action: 'INVOICE_ISSUED', entityType: 'invoice', entityId: inv.id,
        details: { folio: `${inv.series}-${inv.folio}`, uuid: inv.uuid, global: `${q.year}-${q.month}`, payments: rows.length, total: inv.total } });
      return { id: inv.id, uuid: inv.uuid, folio: `${inv.series}-${inv.folio}`, total: inv.total, payments: rows.length };
    });
  }

  // --- Cancelación y sustitución ---------------------------------------
  cancel(a: Actor, id: string, b: In<typeof cancelSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const inv = await this.lockInvoice(db, a, id);
      if (inv.status === 'CANCELADA') throw new ConflictException('La factura ya está cancelada');
      if (inv.status === 'CANCELACION_PENDIENTE') throw new ConflictException('La cancelación ya se pidió; falta que el receptor la acepte');
      // Si ya se sustituyó y su cancelación falló, se reintenta con el motivo 01.
      const replacement = inv.replaced_by_id ? (await db.query(`SELECT uuid FROM invoices WHERE id = $1`, [inv.replaced_by_id])).rows[0].uuid : null;
      const motive = replacement ? '01' : b.motive;
      if (!motive) throw new BadRequestException('Elige el motivo de cancelación');
      const r = await this.pac.cancel(inv.provider_id, inv.uuid, motive, replacement ?? undefined);
      await this.markCancel(db, inv, motive, b.reason, r.status);
      return { status: r.status };
    });
  }

  /** Corregir datos del receptor: se timbra una nueva con relación 04 y se cancela la anterior con motivo 01. */
  replace(a: Actor, id: string, b: In<typeof replaceSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      const old = await this.lockInvoice(db, a, id);
      if (old.kind !== 'PACIENTE') throw new ConflictException('La factura global no se sustituye: cancélala y emite otra');
      if (old.status !== 'VIGENTE' || old.replaced_by_id) throw new ConflictException('Solo se sustituye una factura vigente');
      const receiver = await this.profile(db, b.taxProfileId, old.patient_id);
      const { rows: items } = await db.query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY position`, [id]);
      await db.query(`UPDATE invoice_items SET active = false WHERE invoice_id = $1`, [id]);
      const inv = await this.stampAndSave(db, a, em, {
        kind: 'PACIENTE', patientId: old.patient_id, taxProfileId: b.taxProfileId, receiver, paymentForm: old.payment_form, replaces: old.uuid,
        items: items.map((i): DraftItem => ({ paymentId: i.payment_id, ident: i.ident ?? undefined, productKey: i.product_key, unitKey: i.unit_key,
          unitName: i.unit_key === 'E48' ? 'Unidad de servicio' : 'Actividad', description: i.description, quantity: Number(i.quantity),
          unitPrice: Number(i.unit_price), subtotal: n(i.subtotal), tax: i.tax, iva: n(i.iva), total: n(i.total) })),
      });
      await db.query(`UPDATE invoices SET replaced_by_id = $2 WHERE id = $1`, [id, inv.id]);
      let cancelStatus: string;
      try {
        const r = await this.pac.cancel(old.provider_id, old.uuid, '01', inv.uuid);
        await this.markCancel(db, { ...old, replaced_by_id: inv.id }, '01', 'Sustituida por corrección de datos', r.status);
        cancelStatus = r.status;
      } catch (e) {
        // La nueva ya está timbrada: se guarda y la cancelación de la anterior queda para reintentar.
        await db.query(`UPDATE invoices SET cancel_error = $2 WHERE id = $1`, [id, (e as Error).message.slice(0, 500)]);
        cancelStatus = 'ERROR';
      }
      await this.audit.log(db, { action: 'INVOICE_REPLACED', entityType: 'invoice', entityId: id, patientId: old.patient_id,
        details: { old: old.uuid, new: inv.uuid, cancel: cancelStatus } });
      return { id: inv.id, uuid: inv.uuid, folio: `${inv.series}-${inv.folio}`, oldStatus: cancelStatus };
    });
  }

  /** Para cancelaciones que esperan la aceptación del receptor. */
  refresh(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const inv = await this.lockInvoice(db, a, id);
      if (inv.status !== 'CANCELACION_PENDIENTE') return { status: inv.status };
      const r = await this.pac.status(inv.provider_id);
      if (r.status === 'CANCELADA') await this.markCancel(db, inv, inv.cancel_motive, inv.cancel_reason, 'CANCELADA');
      return { status: r.status === 'CANCELADA' ? 'CANCELADA' : 'CANCELACION_PENDIENTE' };
    });
  }

  // --- Archivos y envío ------------------------------------------------
  pdf(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { inv, buffer } = await this.renderPdf(db, id);
      await this.audit.log(db, { action: 'INVOICE_DOWNLOADED', entityType: 'invoice', entityId: id, patientId: inv.patient_id, details: { format: 'PDF' } });
      return { filename: `Factura ${inv.series}-${inv.folio}.pdf`, buffer };
    });
  }

  xml(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [inv] } = await db.query(`SELECT series, folio, xml, patient_id FROM invoices WHERE id = $1`, [id]);
      if (!inv) throw new NotFoundException('Factura no encontrada');
      await this.audit.log(db, { action: 'INVOICE_DOWNLOADED', entityType: 'invoice', entityId: id, patientId: inv.patient_id, details: { format: 'XML' } });
      return { filename: `Factura ${inv.series}-${inv.folio}.xml`, buffer: Buffer.from(inv.xml, 'utf8') };
    });
  }

  email(a: Actor, id: string, b: In<typeof emailSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [inv] } = await db.query(`SELECT receiver->>'email' AS email, kind FROM invoices WHERE id = $1`, [id]);
      if (!inv) throw new NotFoundException('Factura no encontrada');
      const to = b.to ?? inv.email;
      if (!to) throw new BadRequestException('Escribe el correo al que se enviará');
      const { rows: [c] } = await db.query(`SELECT timezone FROM clinics WHERE id = app_clinic_id()`);
      if (!(await this.sendEmail(db, id, to, c.timezone))) throw new ConflictException('No se pudo enviar el correo; intenta más tarde o descarga los archivos');
      return { ok: true };
    });
  }

  // --- Internos --------------------------------------------------------
  private async patientExists(db: Db, id: string) {
    if (!(await db.query(`SELECT 1 FROM patients WHERE id = $1`, [id])).rowCount) throw new NotFoundException('Paciente no encontrado');
  }

  private async emitter(db: Db): Promise<Emitter> {
    const { rows: [c] } = await db.query(
      `SELECT name, legal_name, rfc, tax_regime, tax_zip, invoice_series, global_series, default_product_key, default_tax, timezone
         FROM clinics WHERE id = app_clinic_id()`);
    if (!c.legal_name || !c.rfc || !c.tax_regime || !c.tax_zip) {
      throw new ConflictException('Faltan los datos fiscales de la clínica (Configuración → Facturación)');
    }
    return { rfc: c.rfc, name: c.legal_name, regime: c.tax_regime, zip: c.tax_zip, series: c.invoice_series, globalSeries: c.global_series,
      defaultProductKey: c.default_product_key, defaultTax: c.default_tax, timezone: c.timezone, clinicName: c.name };
  }

  private async profile(db: Db, id: string, patientId: string): Promise<Receiver> {
    const { rows: [t] } = await db.query(
      `SELECT rfc, legal_name, tax_regime, zip, cfdi_use, email FROM patient_tax_profiles WHERE id = $1 AND patient_id = $2 AND archived_at IS NULL`,
      [id, patientId]);
    if (!t) throw new NotFoundException('Datos fiscales no encontrados para este paciente');
    return { rfc: t.rfc, name: t.legal_name, regime: t.tax_regime, zip: t.zip, use: t.cfdi_use, email: t.email };
  }

  private async notInvoiced(db: Db, paymentIds: string[]) {
    const { rows: [x] } = await db.query(
      `SELECT i.kind, i.series || '-' || i.folio AS folio FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
        WHERE it.payment_id = ANY($1::uuid[]) AND it.active LIMIT 1`, [paymentIds]);
    if (x) throw new ConflictException(`El pago ya está en la factura ${x.kind === 'GLOBAL' ? 'global ' : ''}${x.folio}`);
  }

  /** Conceptos de una factura individual: lo que cubrió el pago, con la clave y el IVA de cada servicio. */
  private async paymentItems(db: Db, paymentId: string, em: Emitter): Promise<DraftItem[]> {
    const { rows } = await db.query(
      `SELECT x.amount, c.description, c.service_date, coalesce(st.sat_product_key, pst.sat_product_key) AS product_key,
              coalesce(st.tax, pst.tax) AS tax, coalesce(st.name, pst.name) AS service
         FROM payment_allocations x JOIN charges c ON c.id = x.charge_id
         LEFT JOIN service_types st ON st.id = c.service_type_id
         LEFT JOIN patient_packages k ON k.id = c.package_id LEFT JOIN service_types pst ON pst.id = k.service_type_id
        WHERE x.payment_id = $1 ORDER BY c.service_date, c.created_at`, [paymentId]);
    return rows.map((r) => {
      const key = r.product_key ?? em.defaultProductKey;
      if (!key) throw new ConflictException(`Falta la clave SAT ${r.service ? `del servicio «${r.service}»` : 'por omisión de la clínica'} (Configuración)`);
      const tax: Tax = r.tax ?? em.defaultTax;
      const date = String(r.service_date instanceof Date ? r.service_date.toISOString() : r.service_date).slice(0, 10);
      return serviceItem(paymentId, key, `${r.description} (${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)})`, splitTax(n(r.amount), tax), tax);
    });
  }

  private monthClosed(q: { year: number; month: number }, tz: string) {
    const now = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).format(new Date());
    return `${q.year}-${String(q.month).padStart(2, '0')}` < now.slice(0, 7);
  }

  private async globalPayments(db: Db, q: { year: number; month: number }, tz: string, lock = false) {
    const { rows } = await db.query(
      `SELECT p.id, p.folio, p.amount, p.method, p.received_at FROM payments p
        WHERE p.clinic_id = app_clinic_id() AND p.voided_at IS NULL
          AND date_trunc('month', p.received_at AT TIME ZONE $3)::date = make_date($1, $2, 1)
          AND NOT EXISTS (SELECT 1 FROM invoice_items it WHERE it.payment_id = p.id AND it.active)
        ORDER BY p.received_at, p.folio ${lock ? 'FOR UPDATE OF p' : ''}`, [q.year, q.month, tz]);
    return rows;
  }

  /** Conceptos de la global: uno por pago y tasa; lo no aplicado a cargos lleva la tasa por omisión. */
  private async globalItems(db: Db, payments: { id: string; folio: string; amount: unknown }[], em: Emitter) {
    if (!payments.length) return [];
    const { rows } = await db.query(
      `SELECT x.payment_id, coalesce(st.tax, pst.tax, $2::tax_treatment) AS tax, sum(x.amount) AS amount
         FROM payment_allocations x JOIN charges c ON c.id = x.charge_id
         LEFT JOIN service_types st ON st.id = c.service_type_id
         LEFT JOIN patient_packages k ON k.id = c.package_id LEFT JOIN service_types pst ON pst.id = k.service_type_id
        WHERE x.payment_id = ANY($1::uuid[]) GROUP BY 1, 2`, [payments.map((p) => p.id), em.defaultTax]);
    const items: DraftItem[] = [];
    for (const p of payments) {
      const parts = new Map<Tax, number>();
      for (const r of rows.filter((r) => r.payment_id === p.id)) parts.set(r.tax, n((parts.get(r.tax) ?? 0) + n(r.amount)));
      const rest = n(n(p.amount) - [...parts.values()].reduce((s, v) => s + v, 0));
      if (rest > 0) parts.set(em.defaultTax, n((parts.get(em.defaultTax) ?? 0) + rest));
      for (const [tax, amount] of parts) if (amount > 0) items.push(globalItem(p.id, p.folio, splitTax(amount, tax), tax));
    }
    return items;
  }

  private async stampAndSave(db: Db, a: Actor, em: Emitter, o: {
    kind: 'PACIENTE' | 'GLOBAL'; patientId?: string; taxProfileId?: string; receiver: Receiver; items: DraftItem[]; paymentForm: string;
    global?: CfdiDraft['global']; replaces?: string;
  }) {
    if (!o.items.length) throw new ConflictException('No hay conceptos que facturar');
    const series = o.kind === 'GLOBAL' ? em.globalSeries : em.series;
    const { rows: [f] } = await db.query(`SELECT next_folio($1) AS f`, [`CFDI${series}`]);
    const folio = String(f.f).slice(String(f.f).indexOf('-') + 1);
    const draft: CfdiDraft = {
      series, folio, issuedAt: new Date(), paymentForm: o.paymentForm, emitter: em, receiver: o.receiver, items: o.items,
      subtotal: n(o.items.reduce((s, i) => s + i.subtotal, 0)), iva: n(o.items.reduce((s, i) => s + i.iva, 0)),
      total: n(o.items.reduce((s, i) => s + i.total, 0)), global: o.global, replaces: o.replaces,
    };
    const st = await this.pac.stamp(draft, em.timezone);
    const { rows: [inv] } = await db.query(
      `INSERT INTO invoices (clinic_id, kind, patient_id, tax_profile_id, series, folio, uuid, provider_id, issued_at, stamped_at, sat_cert,
          seal_tail, emitter, receiver, payment_form, subtotal, iva, total, global_year, global_month, replaces_id, xml, simulated, issued_by)
       VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
               (SELECT id FROM invoices WHERE uuid = $20::uuid), $21, $22, app_user_id())
       RETURNING id, series, folio, uuid, total`,
      [o.kind, o.patientId ?? null, o.taxProfileId ?? null, series, folio, st.uuid, st.providerId, draft.issuedAt, st.stampedAt, st.satCert,
       st.sealTail, JSON.stringify({ rfc: em.rfc, name: em.name, regime: em.regime, zip: em.zip }), JSON.stringify(o.receiver), o.paymentForm,
       draft.subtotal, draft.iva, draft.total, o.global?.year ?? null, o.global?.month ?? null, o.replaces ?? null, st.xml, st.simulated]);
    let pos = 0;
    for (const i of o.items) {
      await db.query(
        `INSERT INTO invoice_items (clinic_id, invoice_id, payment_id, position, ident, product_key, unit_key, description, quantity, unit_price,
            subtotal, tax, iva, total) VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [inv.id, i.paymentId, ++pos, i.ident ?? null, i.productKey, i.unitKey, i.description, i.quantity, i.unitPrice, i.subtotal, i.tax, i.iva, i.total]);
    }
    return { ...inv, total: n(inv.total) };
  }

  private async lockInvoice(db: Db, a: Actor, id: string) {
    const { rows: [k] } = await db.query(`SELECT kind FROM invoices WHERE id = $1`, [id]);
    if (!k) throw new NotFoundException('Factura no encontrada');
    // Sin esta revisión previa, la RLS ocultaría la global al bloquearla y respondería 404.
    if (k.kind === 'GLOBAL' && !a.roles.includes('DIRECCION')) throw new ForbiddenException('La factura global la maneja Dirección');
    const { rows: [inv] } = await db.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    return inv;
  }

  private async markCancel(db: Db, inv: Record<string, any>, motive: string, reason: string, status: string) {
    await db.query(
      `UPDATE invoices SET status = $2::invoice_status, cancel_motive = $3, cancel_reason = $4, cancel_error = NULL,
              cancel_requested_by = coalesce(cancel_requested_by, app_user_id()), cancel_requested_at = coalesce(cancel_requested_at, now()),
              cancelled_at = CASE WHEN $2 = 'CANCELADA' THEN now() END
        WHERE id = $1`, [inv.id, status, motive, reason]);
    // Al cancelarse, sus pagos quedan libres para otra factura (o para anularse).
    if (status === 'CANCELADA') await db.query(`UPDATE invoice_items SET active = false WHERE invoice_id = $1 AND active`, [inv.id]);
    await this.audit.log(db, { action: status === 'CANCELADA' ? 'INVOICE_CANCELLED' : 'INVOICE_CANCEL_REQUESTED', entityType: 'invoice',
      entityId: inv.id, patientId: inv.patient_id, details: { uuid: inv.uuid, motive, reason } });
  }

  private async renderPdf(db: Db, id: string) {
    const { rows: [inv] } = await db.query(
      `SELECT i.*, c.name AS clinic_name, c.timezone, r.uuid AS replaces_uuid FROM invoices i JOIN clinics c ON c.id = i.clinic_id
         LEFT JOIN invoices r ON r.id = i.replaces_id WHERE i.id = $1`, [id]);
    if (!inv) throw new NotFoundException('Factura no encontrada');
    const { rows: items } = await db.query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY position`, [id]);
    const buffer = await invoicePdf({
      kind: inv.kind, series: inv.series, folio: inv.folio, uuid: inv.uuid, issuedAt: inv.issued_at.toISOString(), stampedAt: inv.stamped_at.toISOString(),
      satCert: inv.sat_cert, sealTail: inv.seal_tail, simulated: inv.simulated, paymentForm: inv.payment_form, clinicName: inv.clinic_name,
      emitter: inv.emitter, receiver: inv.receiver, subtotal: n(inv.subtotal), iva: n(inv.iva), total: n(inv.total),
      items: items.map((i) => ({ ident: i.ident, productKey: i.product_key, unitKey: i.unit_key, description: i.description, quantity: Number(i.quantity),
        unitPrice: Number(i.unit_price), subtotal: n(i.subtotal), tax: i.tax, iva: n(i.iva), total: n(i.total) })),
      global: inv.global_year ? { year: inv.global_year, month: inv.global_month } : undefined,
      replaces: inv.replaces_uuid, cancelled: inv.cancelled_at ? { at: inv.cancelled_at.toISOString(), motive: inv.cancel_motive } : null,
    }, inv.timezone);
    return { inv, buffer };
  }

  private async sendEmail(db: Db, id: string, to: string, tz: string) {
    if (!this.messaging.channels().EMAIL) return false;
    const { inv, buffer } = await this.renderPdf(db, id);
    const name = `Factura ${inv.series}-${inv.folio}`;
    try {
      await this.messaging.send({
        channel: 'EMAIL', to, subject: `${name} · ${inv.emitter.name}`, params: [], linkSuffix: '',
        text: `Hola:\n\nTe enviamos la factura ${inv.series}-${inv.folio} por ${fmtMoney(n(inv.total))}, emitida el ${new Intl.DateTimeFormat('es-MX', {
          timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(inv.issued_at)}.\nFolio fiscal: ${String(inv.uuid).toUpperCase()}\n\n` +
          `Adjuntamos el PDF y el XML.\n\n${inv.emitter.name}`,
        attachments: [{ name: `${name}.pdf`, content: buffer }, { name: `${name}.xml`, content: Buffer.from(inv.xml, 'utf8') }],
      });
    } catch (e) {
      this.logger.warn(`No se envió la factura ${name}: ${(e as Error).message}`);
      return false;
    }
    await db.query(`UPDATE invoices SET emailed_at = now() WHERE id = $1`, [id]);
    await this.audit.log(db, { action: 'INVOICE_EMAILED', entityType: 'invoice', entityId: id, patientId: inv.patient_id });
    return true;
  }
}

const INVOICE_LIST = `
  SELECT i.id, i.kind, i.patient_id, i.series, i.folio, i.uuid, i.status, i.issued_at, i.subtotal, i.iva, i.total, i.simulated,
         i.receiver->>'rfc' AS receiver_rfc, i.receiver->>'name' AS receiver_name, i.global_year, i.global_month, i.emailed_at,
         i.cancel_motive, i.cancel_reason, i.cancel_error, i.cancelled_at, i.replaced_by_id, i.replaces_id,
         (SELECT string_agg(DISTINCT p.folio, ', ') FROM invoice_items it JOIN payments p ON p.id = it.payment_id WHERE it.invoice_id = i.id) AS payments,
         CASE WHEN i.patient_id IS NOT NULL THEN (SELECT concat_ws(' ', pt.first_name, pt.last_name) FROM patients pt WHERE pt.id = i.patient_id) END AS paciente,
         u.full_name AS emitio
    FROM invoices i JOIN users u ON u.id = i.issued_by`;

const money = (r: Record<string, any>) => ({ ...r, subtotal: n(r.subtotal), iva: n(r.iva), total: n(r.total),
  periodo: r.global_year ? `${MONTHS[r.global_month - 1]} ${r.global_year}` : null });
const fmtMoney = (v: number) => `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
