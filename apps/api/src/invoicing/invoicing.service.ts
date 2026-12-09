import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { MessagingService } from '../messaging/messaging.service';
import type { Actor, RequestMeta } from '../common/actor';
import { CfdiDraft, DraftItem, Party, Receiver, globalItem, serviceItem } from './cfdi';
import { PacService } from './pac.service';
import { invoicePdf } from './invoice-pdf';
import { CFDI_USES, PAYMENT_FORM, PUBLIC_RFC, receiverProblems, REGIMES, splitTax } from './sat';
import { localToDate, parseSatCfdi, SatCfdi, SatXmlError } from './sat-xml';
import { APP_CONFIG, AppConfig } from '../config';
import {
  cancelSchema, discardSchema, emailSchema, issueSchema, listSchema, periodSchema, registerSchema, replaceSchema, settingsSchema, taxProfileSchema,
} from './invoicing.schemas';

type In<S extends z.ZodType> = z.infer<S>;
type Tax = 'IVA16' | 'EXENTO';
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

interface Emitter extends Party { series: string; globalSeries: string; defaultProductKey: string | null; defaultTax: Tax; timezone: string; clinicName: string }

/**
 * Facturación CFDI 4.0 (Fase 5d, ajustada). Se factura lo cobrado:
 *  - Factura a nombre del paciente (o de quien él indique) por un pago ya aplicado a cargos.
 *  - Factura global mensual a público en general con los pagos que nadie pidió facturar.
 * Un pago solo puede estar en una factura vigente; para anular un pago facturado hay que cancelar la factura.
 * Por omisión (modo portal) el sistema arma la solicitud con todos los datos, Recepción la emite en el portal
 * del SAT y registra aquí el XML que le entrega; la solicitud reserva sus pagos mientras tanto.
 * En modo PAC el timbrado ocurre dentro de la transacción: si algo falla después de timbrar, el PAC tiene un
 * CFDI que la base no registró (raro, pero hay que revisarlo en el portal del PAC).
 * Un pago puede estar a la vez en la global y en una factura a nombre del paciente (la pidió después);
 * en ese caso la global se sustituye por otra sin ese pago.
 */
@Injectable()
export class InvoicingService {
  private readonly logger = new Logger('Facturación');
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly pac: PacService,
    private readonly messaging: MessagingService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Modo portal: el sistema prepara la solicitud y Recepción la emite en el portal del SAT. */
  get portal() { return this.config.INVOICE_MODE === 'portal'; }

  // --- Configuración ---------------------------------------------------
  settings(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [c] } = await db.query(
        `SELECT legal_name, rfc, tax_regime, tax_zip, invoice_series, global_series, default_product_key, default_tax FROM clinics WHERE id = app_clinic_id()`);
      return { legalName: c.legal_name, rfc: c.rfc, taxRegime: c.tax_regime, taxZip: c.tax_zip, invoiceSeries: c.invoice_series,
        globalSeries: c.global_series, defaultProductKey: c.default_product_key, defaultTax: c.default_tax,
        mode: this.portal ? 'portal' : this.pac.mode, sandbox: this.pac.sandbox, ready: !!(c.legal_name && c.rfc && c.tax_regime && c.tax_zip && c.default_product_key) };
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
                (SELECT i.series || '-' || i.folio || CASE WHEN i.status = 'POR_EMITIR' THEN ' (por emitir)' ELSE '' END
                   FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
                  WHERE it.payment_id = p.id AND it.active AND i.kind = 'PACIENTE' LIMIT 1) AS invoiced_in,
                (SELECT i.series || '-' || i.folio FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
                  WHERE it.payment_id = p.id AND it.active AND i.kind = 'GLOBAL' LIMIT 1) AS global_in
           FROM payments p WHERE p.patient_id = $1 AND p.voided_at IS NULL ORDER BY p.received_at DESC`, [patientId]);
      return {
        profiles,
        invoices: invoices.map(money),
        payments: payments.map((p) => {
          const amount = n(p.amount), applied = n(p.applied);
          const blocker = p.invoiced_in ? `Ya está en la factura ${p.invoiced_in}`
            : !PAYMENT_FORM[p.method] ? 'Pago con forma «Otro»: no se puede facturar como pagado'
            : applied < amount ? `Tiene ${fmtMoney(amount - applied)} sin aplicar a cargos (anticipo): factúralo cuando se use`
            : null;
          return { id: p.id, folio: p.folio, amount, method: p.method, received_at: p.received_at, invoiceable: !blocker, blocker,
            inGlobal: p.global_in ?? null };
        }),
      };
    });
  }

  list(a: Actor, q: In<typeof listSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(
        `${INVOICE_LIST} WHERE i.status = 'POR_EMITIR' OR (i.issued_at::date >= coalesce($1::date, current_date - 31)
            AND i.issued_at::date <= coalesce($2::date, current_date)) ORDER BY i.status = 'POR_EMITIR' DESC, i.issued_at DESC LIMIT 500`, [q.from ?? null, q.to ?? null]);
      return rows.map(money);
    });
  }

  // --- Emisión ---------------------------------------------------------
  /**
   * Factura a nombre de quien la pide por un pago ya aplicado a cargos.
   * Modo portal: queda como solicitud «por emitir» (reserva el pago) hasta que Recepción registre el XML del SAT.
   * Si el pago ya estaba en la factura global, se permite: después hay que sustituir la global sin ese pago.
   */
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
      await this.notInvoiced(db, [paymentId], 'PACIENTE');
      const inGlobal = await this.globalOf(db, paymentId);
      const receiver = await this.profile(db, b.taxProfileId, p.patient_id);
      const items = await this.paymentItems(db, paymentId, em);
      const inv = await this.save(db, a, em, {
        kind: 'PACIENTE', patientId: p.patient_id, taxProfileId: b.taxProfileId, receiver, items, paymentForm: form,
      });
      await this.audit.log(db, { action: inv.status === 'POR_EMITIR' ? 'INVOICE_PREPARED' : 'INVOICE_ISSUED', entityType: 'invoice', entityId: inv.id,
        patientId: p.patient_id, details: { folio: `${inv.series}-${inv.folio}`, uuid: inv.uuid, payment: p.folio, total: inv.total, global: inGlobal } });
      const emailed = inv.status === 'VIGENTE' && b.sendEmail && receiver.email ? await this.sendEmail(db, inv.id, receiver.email, em.timezone) : false;
      return { id: inv.id, uuid: inv.uuid, status: inv.status, folio: `${inv.series}-${inv.folio}`, total: inv.total, emailed, globalToAdjust: inGlobal };
    });
  }

  /** Pagos del mes que no tienen factura: lo que iría en la global. */
  globalPreview(a: Actor, q: In<typeof periodSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      const { rows: [existing] } = await db.query(
        `SELECT id, series || '-' || folio AS folio, status FROM invoices
          WHERE kind = 'GLOBAL' AND global_year = $1 AND global_month = $2 AND status NOT IN ('CANCELADA', 'DESCARTADA') AND replaced_by_id IS NULL`,
        [q.year, q.month]);
      const rows = await this.globalPayments(db, q, em.timezone);
      const lines = await this.globalItems(db, rows, em);
      return {
        year: q.year, month: q.month, closed: this.monthClosed(q, em.timezone), existing: existing ?? null,
        deadline: globalDeadline(q, em.timezone),
        payments: rows.map((r) => ({ id: r.id, folio: r.folio, received_at: r.received_at, amount: n(r.amount), method: r.method })),
        subtotal: n(lines.reduce((s, i) => s + i.subtotal, 0)), iva: n(lines.reduce((s, i) => s + i.iva, 0)), total: n(lines.reduce((s, i) => s + i.total, 0)),
      };
    });
  }

  /** Aviso para Caja: la global del mes anterior que falta emitir y las que hay que ajustar. */
  pendingWork(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [c] } = await db.query(`SELECT timezone FROM clinics WHERE id = app_clinic_id()`);
      const now = new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone, year: 'numeric', month: '2-digit' }).format(new Date());
      const d = new Date(Date.UTC(+now.slice(0, 4), +now.slice(5, 7) - 2, 1));
      const prev = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
      const { rows: [g] } = await db.query(
        `SELECT status, series || '-' || folio AS folio FROM invoices WHERE kind = 'GLOBAL' AND global_year = $1 AND global_month = $2
            AND status NOT IN ('CANCELADA', 'DESCARTADA') ORDER BY (replaced_by_id IS NULL) DESC LIMIT 1`, [prev.year, prev.month]);
      const { rows: [u] } = await db.query(
        `SELECT count(*)::int AS n FROM payments p WHERE p.voided_at IS NULL
            AND date_trunc('month', p.received_at AT TIME ZONE $3)::date = make_date($1, $2, 1)
            AND NOT EXISTS (SELECT 1 FROM invoice_items it WHERE it.payment_id = p.id AND it.active)`, [prev.year, prev.month, c.timezone]);
      const { rows: [k] } = await db.query(
        `SELECT count(*) FILTER (WHERE status = 'POR_EMITIR')::int AS por_emitir,
                count(*) FILTER (WHERE ${NEEDS_ADJUST})::int AS por_ajustar,
                count(*) FILTER (WHERE ${PENDING_CANCEL})::int AS por_cancelar
           FROM invoices i`);
      return {
        global: { ...prev, deadline: globalDeadline(prev, c.timezone), status: g?.status ?? null, folio: g?.folio ?? null, unbilledPayments: u.n },
        porEmitir: k.por_emitir, porAjustar: k.por_ajustar, porCancelar: k.por_cancelar,
      };
    });
  }

  issueGlobal(a: Actor, q: In<typeof periodSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      if (!this.monthClosed(q, em.timezone)) throw new ConflictException('La factura global se emite cuando el mes ya terminó');
      const inv = await this.saveGlobal(db, a, em, q);
      await this.audit.log(db, { action: inv.status === 'POR_EMITIR' ? 'INVOICE_PREPARED' : 'INVOICE_ISSUED', entityType: 'invoice', entityId: inv.id,
        details: { folio: `${inv.series}-${inv.folio}`, uuid: inv.uuid, global: `${q.year}-${q.month}`, payments: inv.payments, total: inv.total } });
      return { id: inv.id, uuid: inv.uuid, status: inv.status, folio: `${inv.series}-${inv.folio}`, total: inv.total, payments: inv.payments };
    });
  }

  // --- Portal del SAT --------------------------------------------------
  /** Todo lo que hay que capturar en el portal del SAT, o lo que se facturó. */
  detail(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [inv] } = await db.query(
        `SELECT ${INVOICE_COLS}, (SELECT r.uuid FROM invoices r WHERE r.id = i.replaces_id) AS replaces_uuid,
                i.emitter, i.receiver, i.payment_form, i.sat_pdf IS NOT NULL AS has_sat_pdf
           ${INVOICE_FROM} WHERE i.id = $1`, [id]);
      if (!inv) throw new NotFoundException('Factura no encontrada');
      const { rows: items } = await db.query(
        `SELECT it.position, it.ident, it.product_key, it.unit_key, it.description, it.quantity, it.unit_price, it.subtotal, it.tax, it.iva, it.total,
                p.folio AS payment_folio
           FROM invoice_items it JOIN payments p ON p.id = it.payment_id WHERE it.invoice_id = $1 ORDER BY it.position`, [id]);
      const { has_sat_pdf, ...rest } = inv;
      return {
        ...money(rest), hasSatPdf: has_sat_pdf,
        paymentFormLabel: PAYMENT_FORM_LABEL[inv.payment_form] ?? inv.payment_form,
        items: items.map((i) => ({ ...i, quantity: Number(i.quantity), unit_price: Number(i.unit_price), subtotal: n(i.subtotal), iva: n(i.iva), total: n(i.total),
          objetoImp: '02', unitName: i.unit_key === 'E48' ? 'Unidad de servicio' : 'Actividad' })),
        portal: {
          tipo: 'I - Ingreso', metodoPago: 'PUE - Pago en una sola exhibición', moneda: 'MXN', exportacion: '01 - No aplica',
          usoCfdi: `${inv.receiver.use} - ${CFDI_USES[inv.receiver.use]?.label ?? ''}`,
          regimenReceptor: `${inv.receiver.regime} - ${REGIMES[inv.receiver.regime]?.label ?? ''}`,
          global: inv.kind === 'GLOBAL' ? { periodicidad: '04 - Mensual', meses: String(inv.global_month).padStart(2, '0'), anio: inv.global_year } : null,
          relacion: inv.replaces_uuid ? { tipo: '04 - Sustitución de los CFDI previos', uuid: String(inv.replaces_uuid).toUpperCase() } : null,
        },
      };
    });
  }

  /** Registra la factura que Recepción emitió en el portal: se compara el XML del SAT con la solicitud. */
  register(a: Actor, id: string, b: In<typeof registerSchema>, m: RequestMeta) {
    let x: SatCfdi;
    try { x = parseSatCfdi(b.xml); } catch (e) {
      throw new BadRequestException(e instanceof SatXmlError ? e.message : 'No se pudo leer el XML');
    }
    const pdf = b.pdfBase64 ? Buffer.from(b.pdfBase64, 'base64') : null;
    if (pdf && pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new BadRequestException('El archivo PDF no es válido');
    return this.db.asActor(a, m, async (db) => {
      const { rows: [inv] } = await db.query(
        `SELECT i.*, (SELECT r.uuid FROM invoices r WHERE r.id = i.replaces_id) AS replaces_uuid, c.timezone
           FROM invoices i JOIN clinics c ON c.id = i.clinic_id WHERE i.id = $1 FOR UPDATE OF i`, [id]);
      if (!inv) throw new NotFoundException('Factura no encontrada');
      if (inv.status !== 'POR_EMITIR') throw new ConflictException('Esta factura ya no está por emitir');
      const problems: string[] = [];
      if (x.version !== '4.0') problems.push(`El CFDI es versión ${x.version}; se espera 4.0`);
      if (x.tipo !== 'I') problems.push('El CFDI no es de tipo Ingreso');
      if (x.emisorRfc !== inv.emitter.rfc) problems.push(`El emisor (${x.emisorRfc}) no es el RFC de la clínica (${inv.emitter.rfc})`);
      if (x.receptorRfc !== inv.receiver.rfc) problems.push(`El receptor (${x.receptorRfc}) no es el de la solicitud (${inv.receiver.rfc})`);
      if (!(Math.abs(x.total - n(inv.total)) < 0.015)) problems.push(`El total (${fmtMoney(x.total)}) no coincide con la solicitud (${fmtMoney(n(inv.total))})`);
      if (x.serie && x.folio && `${x.serie}-${x.folio}` !== `${inv.series}-${inv.folio}`) {
        problems.push(`Serie y folio (${x.serie}-${x.folio}) no son los de la solicitud (${inv.series}-${inv.folio}): ¿es otro XML?`);
      }
      if (inv.kind === 'GLOBAL' && (!x.global || Number(x.global.meses) !== inv.global_month || Number(x.global.anio) !== inv.global_year)) {
        problems.push(`Falta la información global del periodo ${String(inv.global_month).padStart(2, '0')}/${inv.global_year}`);
      }
      if (inv.replaces_uuid && !x.relacionados.some((r) => r.tipo === '04' && r.uuids.includes(String(inv.replaces_uuid)))) {
        problems.push(`Falta relacionar la factura que sustituye (tipo 04, UUID ${String(inv.replaces_uuid).toUpperCase()})`);
      }
      if (problems.length) throw new BadRequestException(`El XML no corresponde a la solicitud: ${problems.join('. ')}`);
      await db.query(
        `UPDATE invoices SET status = 'VIGENTE', uuid = $2, xml = $3, issued_at = $4, stamped_at = $5, sat_cert = $6, seal_tail = $7,
                sat_pdf = $8, registered_by = app_user_id(), registered_at = now() WHERE id = $1`,
        [id, x.uuid, b.xml, localToDate(x.fecha, inv.timezone), localToDate(x.fechaTimbrado, inv.timezone), x.noCertificadoSat,
         x.selloCfd.slice(-8), pdf]);
      await this.audit.log(db, { action: 'INVOICE_REGISTERED', entityType: 'invoice', entityId: id, patientId: inv.patient_id,
        details: { folio: `${inv.series}-${inv.folio}`, uuid: x.uuid, total: x.total, pdf: !!pdf } });
      const emailed = b.sendEmail && inv.receiver.email ? await this.sendEmail(db, id, inv.receiver.email, inv.timezone) : false;
      return { ok: true, uuid: x.uuid, emailed, cancelOld: inv.replaces_id ?? null };
    });
  }

  /** Una solicitud que no se va a emitir: libera sus pagos. */
  discard(a: Actor, id: string, b: In<typeof discardSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const inv = await this.lockInvoice(db, id);
      if (inv.status !== 'POR_EMITIR') throw new ConflictException('Solo se descarta una solicitud por emitir; una factura emitida se cancela');
      await db.query(`UPDATE invoices SET status = 'DESCARTADA', discarded_by = app_user_id(), discarded_at = now(), discard_reason = $2 WHERE id = $1`,
        [id, b.reason]);
      await db.query(`UPDATE invoice_items SET active = false WHERE invoice_id = $1 AND active`, [id]);
      // Si sustituía a otra, la anterior vuelve a quedar sola.
      if (inv.replaces_id) await db.query(`UPDATE invoices SET replaced_by_id = NULL WHERE id = $1 AND replaced_by_id = $2`, [inv.replaces_id, id]);
      await this.audit.log(db, { action: 'INVOICE_DISCARDED', entityType: 'invoice', entityId: id, patientId: inv.patient_id,
        details: { folio: `${inv.series}-${inv.folio}`, reason: b.reason } });
      return { ok: true };
    });
  }

  // --- Cancelación y sustitución ---------------------------------------
  /** Modo PAC: pide la cancelación. Modo portal: registra la cancelación que se hizo en el SAT. */
  cancel(a: Actor, id: string, b: In<typeof cancelSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const inv = await this.lockInvoice(db, id);
      if (inv.status === 'POR_EMITIR' || inv.status === 'DESCARTADA') throw new ConflictException('Una solicitud no emitida se descarta, no se cancela');
      if (inv.status === 'CANCELADA') throw new ConflictException('La factura ya está cancelada');
      if (inv.status === 'CANCELACION_PENDIENTE') throw new ConflictException('La cancelación ya se pidió; falta que el receptor la acepte');
      // Si ya se sustituyó, se cancela con el motivo 01 (y la sustituta debe estar emitida).
      const replacement = inv.replaced_by_id ? (await db.query(`SELECT uuid, status FROM invoices WHERE id = $1`, [inv.replaced_by_id])).rows[0] : null;
      if (replacement && replacement.status !== 'VIGENTE') throw new ConflictException('Primero emite y registra la factura que la sustituye');
      const motive = replacement ? '01' : b.motive;
      if (!motive) throw new BadRequestException('Elige el motivo de cancelación');
      const status = inv.via === 'PORTAL_SAT' ? (b.pending ? 'CANCELACION_PENDIENTE' : 'CANCELADA')
        : (await this.pac.cancel(inv.provider_id, inv.uuid, motive, replacement?.uuid ?? undefined)).status;
      await this.markCancel(db, inv, motive, b.reason, status);
      return { status };
    });
  }

  /**
   * Corregir una factura: se prepara (o timbra) otra con relación 04 y la anterior se cancela con motivo 01.
   * - A nombre del paciente: con otros datos fiscales.
   * - Global: se recalcula sin los pagos que después se facturaron a nombre de alguien.
   */
  replace(a: Actor, id: string, b: In<typeof replaceSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const em = await this.emitter(db);
      const old = await this.lockInvoice(db, id);
      if (old.status !== 'VIGENTE' || old.replaced_by_id) throw new ConflictException('Solo se sustituye una factura vigente que no tenga ya sustituta');
      const newId = randomUUID();
      // Se liga primero (la llave foránea se revisa al final) para que la global nueva no choque con la anterior.
      await db.query(`UPDATE invoices SET replaced_by_id = $2 WHERE id = $1`, [id, newId]);
      let inv: Awaited<ReturnType<InvoicingService['save']>>;
      if (old.kind === 'GLOBAL') {
        inv = await this.saveGlobal(db, a, em, { year: old.global_year, month: old.global_month }, { id: newId, replaces: old.uuid, replacing: id });
      } else {
        if (!b.taxProfileId) throw new BadRequestException('Elige los datos fiscales correctos');
        const receiver = await this.profile(db, b.taxProfileId, old.patient_id);
        const { rows: items } = await db.query(`SELECT * FROM invoice_items WHERE invoice_id = $1 AND active ORDER BY position`, [id]);
        inv = await this.save(db, a, em, {
          id: newId, kind: 'PACIENTE', patientId: old.patient_id, taxProfileId: b.taxProfileId, receiver, paymentForm: old.payment_form, replaces: old.uuid,
          items: items.map((i): DraftItem => ({ paymentId: i.payment_id, ident: i.ident ?? undefined, productKey: i.product_key, unitKey: i.unit_key,
            unitName: i.unit_key === 'E48' ? 'Unidad de servicio' : 'Actividad', description: i.description, quantity: Number(i.quantity),
            unitPrice: Number(i.unit_price), subtotal: n(i.subtotal), tax: i.tax, iva: n(i.iva), total: n(i.total) })),
        });
      }
      let oldStatus = 'VIGENTE';
      if (inv.status === 'VIGENTE') {
        // Modo PAC: la nueva ya está timbrada; se cancela la anterior.
        try {
          const r = await this.pac.cancel(old.provider_id, old.uuid, '01', inv.uuid ?? undefined);
          await this.markCancel(db, { ...old, replaced_by_id: inv.id }, '01', 'Sustituida por corrección', r.status);
          oldStatus = r.status;
        } catch (e) {
          await db.query(`UPDATE invoices SET cancel_error = $2 WHERE id = $1`, [id, (e as Error).message.slice(0, 500)]);
          oldStatus = 'ERROR';
        }
      }
      await this.audit.log(db, { action: 'INVOICE_REPLACED', entityType: 'invoice', entityId: id, patientId: old.patient_id,
        details: { old: old.uuid, new: inv.uuid, newFolio: `${inv.series}-${inv.folio}`, cancel: oldStatus } });
      return { id: inv.id, uuid: inv.uuid, status: inv.status, folio: `${inv.series}-${inv.folio}`, oldStatus };
    });
  }

  /** Cancelaciones que esperan la aceptación del receptor: se consulta al PAC, o se confirma lo visto en el portal. */
  refresh(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const inv = await this.lockInvoice(db, id);
      if (inv.status !== 'CANCELACION_PENDIENTE') return { status: inv.status };
      const done = inv.via === 'PORTAL_SAT' || (await this.pac.status(inv.provider_id)).status === 'CANCELADA';
      if (done) await this.markCancel(db, inv, inv.cancel_motive, inv.cancel_reason, 'CANCELADA');
      return { status: done ? 'CANCELADA' : 'CANCELACION_PENDIENTE' };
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
      if (!inv.xml) throw new ConflictException('La factura todavía no se emite en el SAT');
      await this.audit.log(db, { action: 'INVOICE_DOWNLOADED', entityType: 'invoice', entityId: id, patientId: inv.patient_id, details: { format: 'XML' } });
      return { filename: `Factura ${inv.series}-${inv.folio}.xml`, buffer: Buffer.from(inv.xml, 'utf8') };
    });
  }

  email(a: Actor, id: string, b: In<typeof emailSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [inv] } = await db.query(`SELECT receiver->>'email' AS email, kind, status FROM invoices WHERE id = $1`, [id]);
      if (!inv) throw new NotFoundException('Factura no encontrada');
      if (inv.status === 'POR_EMITIR' || inv.status === 'DESCARTADA') throw new ConflictException('La factura todavía no se emite en el SAT');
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

  private async notInvoiced(db: Db, paymentIds: string[], kind: 'PACIENTE' | 'GLOBAL') {
    const { rows: [x] } = await db.query(
      `SELECT i.series || '-' || i.folio AS folio, i.status FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
        WHERE it.payment_id = ANY($1::uuid[]) AND it.active AND i.kind = $2 LIMIT 1`, [paymentIds, kind]);
    if (x) throw new ConflictException(`El pago ya está en la factura ${x.folio}${x.status === 'POR_EMITIR' ? ' (por emitir en el SAT)' : ''}`);
  }

  /** Folio de la global vigente donde ya va el pago, si va en alguna. */
  private async globalOf(db: Db, paymentId: string): Promise<string | null> {
    const { rows: [g] } = await db.query(
      `SELECT i.series || '-' || i.folio AS folio FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
        WHERE it.payment_id = $1 AND it.active AND i.kind = 'GLOBAL' LIMIT 1`, [paymentId]);
    return g?.folio ?? null;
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

  /** Pagos del mes sin factura. Al sustituir una global, los de la anterior cuentan como libres. */
  private async globalPayments(db: Db, q: { year: number; month: number }, tz: string, lock = false, replacing: string | null = null) {
    const { rows } = await db.query(
      `SELECT p.id, p.folio, p.amount, p.method, p.received_at FROM payments p
        WHERE p.clinic_id = app_clinic_id() AND p.voided_at IS NULL
          AND date_trunc('month', p.received_at AT TIME ZONE $3)::date = make_date($1, $2, 1)
          AND NOT EXISTS (SELECT 1 FROM invoice_items it WHERE it.payment_id = p.id AND it.active AND it.invoice_id IS DISTINCT FROM $4::uuid)
        ORDER BY p.received_at, p.folio ${lock ? 'FOR UPDATE OF p' : ''}`, [q.year, q.month, tz, replacing]);
    return rows;
  }

  private async saveGlobal(db: Db, a: Actor, em: Emitter, q: { year: number; month: number }, o: { id?: string; replaces?: string; replacing?: string } = {}) {
    const rows = await this.globalPayments(db, q, em.timezone, true, o.replacing ?? null);
    if (!rows.length) {
      throw new ConflictException(o.replacing
        ? 'Ya no quedan pagos para esta global (todos se facturaron a nombre de alguien): cancélala con motivo 02'
        : 'No hay pagos sin facturar en ese mes');
    }
    const items = await this.globalItems(db, rows, em);
    // Forma de pago: la del mayor importe del periodo (sin «Otro», que no tiene clave válida en PUE).
    const byForm = new Map<string, number>();
    for (const r of rows) { const f = PAYMENT_FORM[r.method]; if (f) byForm.set(f, (byForm.get(f) ?? 0) + n(r.amount)); }
    const paymentForm = [...byForm.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? '01';
    const inv = await this.save(db, a, em, {
      id: o.id, kind: 'GLOBAL', items, paymentForm, global: { periodicity: '04', month: q.month, year: q.year }, replaces: o.replaces,
      receiver: { rfc: PUBLIC_RFC, name: 'PUBLICO EN GENERAL', regime: '616', zip: em.zip, use: 'S01' },
    });
    return { ...inv, payments: rows.length };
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

  /** Guarda la factura: en modo portal como solicitud por emitir; en modo PAC, timbrada. */
  private async save(db: Db, a: Actor, em: Emitter, o: {
    id?: string; kind: 'PACIENTE' | 'GLOBAL'; patientId?: string; taxProfileId?: string; receiver: Receiver; items: DraftItem[]; paymentForm: string;
    global?: CfdiDraft['global']; replaces?: string;
  }): Promise<{ id: string; series: string; folio: string; uuid: string | null; total: number; status: 'POR_EMITIR' | 'VIGENTE' }> {
    if (!o.items.length) throw new ConflictException('No hay conceptos que facturar');
    const series = o.kind === 'GLOBAL' ? em.globalSeries : em.series;
    const { rows: [f] } = await db.query(`SELECT next_folio($1) AS f`, [`CFDI${series}`]);
    const folio = String(f.f).slice(String(f.f).indexOf('-') + 1);
    const draft: CfdiDraft = {
      series, folio, issuedAt: new Date(), paymentForm: o.paymentForm, emitter: em, receiver: o.receiver, items: o.items,
      subtotal: n(o.items.reduce((s, i) => s + i.subtotal, 0)), iva: n(o.items.reduce((s, i) => s + i.iva, 0)),
      total: n(o.items.reduce((s, i) => s + i.total, 0)), global: o.global, replaces: o.replaces,
    };
    const st = this.portal ? null : await this.pac.stamp(draft, em.timezone);
    const { rows: [inv] } = await db.query(
      `INSERT INTO invoices (id, clinic_id, kind, patient_id, tax_profile_id, series, folio, uuid, provider_id, issued_at, stamped_at, sat_cert,
          seal_tail, emitter, receiver, payment_form, subtotal, iva, total, global_year, global_month, replaces_id, xml, simulated, issued_by,
          status, via)
       VALUES (coalesce($23::uuid, gen_random_uuid()), app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
               (SELECT id FROM invoices WHERE uuid = $20::uuid), $21, $22, app_user_id(), $24, $25)
       RETURNING id, series, folio, uuid, total, status`,
      [o.kind, o.patientId ?? null, o.taxProfileId ?? null, series, folio, st?.uuid ?? null, st?.providerId ?? null, draft.issuedAt,
       st?.stampedAt ?? null, st?.satCert ?? null, st?.sealTail ?? null, JSON.stringify({ rfc: em.rfc, name: em.name, regime: em.regime, zip: em.zip }),
       JSON.stringify(o.receiver), o.paymentForm, draft.subtotal, draft.iva, draft.total, o.global?.year ?? null, o.global?.month ?? null,
       o.replaces ?? null, st?.xml ?? null, st?.simulated ?? false, o.id ?? null, st ? 'VIGENTE' : 'POR_EMITIR', st ? 'PAC' : 'PORTAL_SAT']);
    let pos = 0;
    for (const i of o.items) {
      await db.query(
        `INSERT INTO invoice_items (clinic_id, invoice_id, payment_id, position, ident, product_key, unit_key, description, quantity, unit_price,
            subtotal, tax, iva, total) VALUES (app_clinic_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [inv.id, i.paymentId, ++pos, i.ident ?? null, i.productKey, i.unitKey, i.description, i.quantity, i.unitPrice, i.subtotal, i.tax, i.iva, i.total]);
    }
    return { ...inv, total: n(inv.total) };
  }

  private async lockInvoice(db: Db, id: string) {
    const { rows: [inv] } = await db.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (!inv) throw new NotFoundException('Factura no encontrada');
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
    if (!inv.uuid) throw new ConflictException('La factura todavía no se emite en el SAT');
    // Si se subió el PDF que dio el portal del SAT, ese es el que vale.
    if (inv.sat_pdf) return { inv, buffer: Buffer.from(inv.sat_pdf) };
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

/** Global vigente que lleva pagos que después se facturaron a nombre de alguien: hay que sustituirla. */
const NEEDS_ADJUST = `i.kind = 'GLOBAL' AND i.status = 'VIGENTE' AND i.replaced_by_id IS NULL AND EXISTS (
  SELECT 1 FROM invoice_items it JOIN invoice_items o ON o.payment_id = it.payment_id AND o.active JOIN invoices oi ON oi.id = o.invoice_id
   WHERE it.invoice_id = i.id AND it.active AND oi.kind = 'PACIENTE')`;
/** Factura ya sustituida por otra emitida: falta cancelarla en el SAT con motivo 01. */
const PENDING_CANCEL = `i.status = 'VIGENTE' AND i.replaced_by_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM invoices r WHERE r.id = i.replaced_by_id AND r.status = 'VIGENTE')`;

const INVOICE_COLS = `i.id, i.kind, i.patient_id, i.series, i.folio, i.uuid, i.status, i.issued_at, i.subtotal, i.iva, i.total, i.simulated,
         i.receiver->>'rfc' AS receiver_rfc, i.receiver->>'name' AS receiver_name, i.global_year, i.global_month, i.emailed_at,
         i.cancel_motive, i.cancel_reason, i.cancel_error, i.cancelled_at, i.replaced_by_id, i.replaces_id,
         (SELECT string_agg(DISTINCT p.folio, ', ') FROM invoice_items it JOIN payments p ON p.id = it.payment_id WHERE it.invoice_id = i.id) AS payments,
         CASE WHEN i.patient_id IS NOT NULL THEN (SELECT concat_ws(' ', pt.first_name, pt.last_name) FROM patients pt WHERE pt.id = i.patient_id) END AS paciente,
         u.full_name AS emitio, i.via, i.registered_at,
         (SELECT r.series || '-' || r.folio FROM invoices r WHERE r.id = i.replaced_by_id) AS replaced_by_folio,
         (SELECT r.status FROM invoices r WHERE r.id = i.replaced_by_id) AS replaced_by_status,
         (${NEEDS_ADJUST}) AS needs_adjust, (${PENDING_CANCEL}) AS pending_cancel`;
const INVOICE_FROM = `FROM invoices i JOIN users u ON u.id = i.issued_by`;
const INVOICE_LIST = `SELECT ${INVOICE_COLS} ${INVOICE_FROM}`;

const PAYMENT_FORM_LABEL: Record<string, string> = { '01': '01 - Efectivo', '03': '03 - Transferencia electrónica de fondos',
  '04': '04 - Tarjeta de crédito', '28': '28 - Tarjeta de débito' };

/**
 * Plazo del SAT para la factura global (regla 2.7.1.21 de la RMF): dentro de las 24 horas siguientes al cierre
 * del periodo. Para la mensual, a más tardar el día 1 del mes siguiente a las 23:59 (hora de la clínica).
 */
function globalDeadline(q: { year: number; month: number }, tz: string) {
  const y = q.month === 12 ? q.year + 1 : q.year, mo = q.month === 12 ? 1 : q.month + 1;
  return localToDate(`${y}-${String(mo).padStart(2, '0')}-01T23:59:59`, tz).toISOString();
}

const money = (r: Record<string, any>) => ({ ...r, subtotal: n(r.subtotal), iva: n(r.iva), total: n(r.total),
  periodo: r.global_year ? `${MONTHS[r.global_month - 1]} ${r.global_year}` : null });
const fmtMoney = (v: number) => `$${v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
