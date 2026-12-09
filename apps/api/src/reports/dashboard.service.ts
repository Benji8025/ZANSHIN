import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import type { Actor, RequestMeta } from '../common/actor';

const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

/**
 * Tableros de Dirección (Fase 5e). Solo cifras agregadas: ningún nombre de paciente ni dato clínico.
 * Los meses se cortan en la zona horaria de la clínica.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  dashboard(a: Actor, month: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [{ tz }] } = await db.query(`SELECT timezone AS tz FROM clinics WHERE id = app_clinic_id()`);
      const start = `${month}-01`;
      const p = [start, tz];
      // Serie de 12 meses que termina en el mes pedido.
      const { rows: monthly } = await db.query(
        `WITH months AS (SELECT generate_series($1::date - interval '11 months', $1::date, interval '1 month')::date AS m),
              pay AS (SELECT date_trunc('month', received_at AT TIME ZONE $2)::date AS m, sum(amount) AS t
                        FROM payments WHERE clinic_id = app_clinic_id() AND voided_at IS NULL GROUP BY 1),
              ch AS (SELECT date_trunc('month', service_date)::date AS m, sum(amount - discount) AS t
                       FROM charges WHERE clinic_id = app_clinic_id() AND cancelled_at IS NULL GROUP BY 1),
              ap AS (SELECT date_trunc('month', lower(period) AT TIME ZONE $2)::date AS m,
                            count(*) FILTER (WHERE status = 'ASISTIO') AS attended,
                            count(*) FILTER (WHERE status = 'NO_ASISTIO') AS no_show,
                            count(*) FILTER (WHERE status = 'CANCELO') AS cancelled
                       FROM appointments WHERE clinic_id = app_clinic_id() GROUP BY 1)
         SELECT to_char(months.m, 'YYYY-MM') AS month, coalesce(pay.t, 0) AS collected, coalesce(ch.t, 0) AS charged,
                coalesce(ap.attended, 0)::int AS attended, coalesce(ap.no_show, 0)::int AS no_show, coalesce(ap.cancelled, 0)::int AS cancelled
           FROM months LEFT JOIN pay USING (m) LEFT JOIN ch USING (m) LEFT JOIN ap USING (m) ORDER BY months.m`, p);

      const { rows: byMethod } = await db.query(
        `SELECT method, count(*)::int AS count, sum(amount) AS total FROM payments
          WHERE clinic_id = app_clinic_id() AND voided_at IS NULL AND date_trunc('month', received_at AT TIME ZONE $2)::date = $1::date
          GROUP BY method ORDER BY sum(amount) DESC`, p);

      const { rows: byProfessional } = await db.query(
        `SELECT coalesce(pp.display_name, u.full_name) AS profesional, pp.discipline,
                count(*) FILTER (WHERE a.status = 'ASISTIO')::int AS attended,
                count(*) FILTER (WHERE a.status = 'NO_ASISTIO')::int AS no_show,
                count(*) FILTER (WHERE a.status = 'CANCELO')::int AS cancelled,
                count(DISTINCT a.patient_id) FILTER (WHERE a.status = 'ASISTIO')::int AS patients,
                coalesce((SELECT sum(c.amount - c.discount) FROM charges c WHERE c.professional_id = a.professional_id AND c.cancelled_at IS NULL
                           AND date_trunc('month', c.service_date)::date = $1::date), 0) AS charged
           FROM appointments a JOIN users u ON u.id = a.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
          WHERE a.clinic_id = app_clinic_id() AND date_trunc('month', lower(a.period) AT TIME ZONE $2)::date = $1::date
          GROUP BY a.professional_id, pp.display_name, u.full_name, pp.discipline ORDER BY attended DESC, profesional`, p);

      // Cartera: lo pendiente hoy, por antigüedad del cargo.
      const { rows: aging } = await db.query(
        `WITH o AS (SELECT c.service_date, c.amount - c.discount - coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.charge_id = c.id), 0) AS due
                      FROM charges c WHERE c.clinic_id = app_clinic_id() AND c.cancelled_at IS NULL)
         SELECT b.bucket, coalesce(sum(o.due) FILTER (WHERE o.due > 0), 0) AS amount, count(*) FILTER (WHERE o.due > 0)::int AS count
           FROM (VALUES (1, '0 a 30 días', 0, 30), (2, '31 a 60 días', 31, 60), (3, '61 a 90 días', 61, 90), (4, 'Más de 90 días', 91, 100000)) AS b(ord, bucket, lo, hi)
           LEFT JOIN o ON (current_date - o.service_date) BETWEEN b.lo AND b.hi
          GROUP BY b.ord, b.bucket ORDER BY b.ord`);

      const { rows: [k] } = await db.query(
        `SELECT
           (SELECT count(DISTINCT patient_id) FROM appointments WHERE clinic_id = app_clinic_id() AND status = 'ASISTIO'
               AND date_trunc('month', lower(period) AT TIME ZONE $2)::date = $1::date)::int AS patients_seen,
           (SELECT count(*) FROM (SELECT patient_id, min(lower(period)) AS first FROM appointments
                                   WHERE clinic_id = app_clinic_id() AND status = 'ASISTIO' GROUP BY patient_id) f
             WHERE date_trunc('month', f.first AT TIME ZONE $2)::date = $1::date)::int AS new_patients,
           (SELECT count(*) FROM (SELECT patient_id, min(lower(period)) AS first FROM appointments
                                   WHERE clinic_id = app_clinic_id() AND status = 'ASISTIO' GROUP BY patient_id) f
             WHERE date_trunc('month', f.first AT TIME ZONE $2)::date = ($1::date - interval '1 month')::date)::int AS new_patients_prev,
           (SELECT coalesce(sum(p.amount), 0) FROM payments p WHERE p.clinic_id = app_clinic_id() AND p.voided_at IS NULL
               AND date_trunc('month', p.received_at AT TIME ZONE $2)::date = $1::date
               AND EXISTS (SELECT 1 FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
                            WHERE it.payment_id = p.id AND it.active AND i.kind = 'PACIENTE')) AS invoiced_named,
           (SELECT coalesce(sum(p.amount), 0) FROM payments p WHERE p.clinic_id = app_clinic_id() AND p.voided_at IS NULL
               AND date_trunc('month', p.received_at AT TIME ZONE $2)::date = $1::date
               AND EXISTS (SELECT 1 FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
                            WHERE it.payment_id = p.id AND it.active AND i.kind = 'GLOBAL')) AS invoiced_global`, p);

      await this.audit.log(db, { action: 'VIEW', entityType: 'dashboard', details: { month } });
      const series = monthly.map((r) => ({ ...r, collected: n(r.collected), charged: n(r.charged) }));
      const cur = series.at(-1)!, prev = series.at(-2)!;
      const rate = (x: { attended: number; no_show: number }) => (x.attended + x.no_show ? x.no_show / (x.attended + x.no_show) : null);
      const receivable = n(aging.reduce((s, b) => s + n(b.amount), 0));
      return {
        month, timezone: tz,
        kpis: {
          collected: cur.collected, collectedPrev: prev.collected,
          charged: cur.charged, chargedPrev: prev.charged,
          attended: cur.attended, attendedPrev: prev.attended,
          noShowRate: rate(cur), noShowRatePrev: rate(prev),
          cancelled: cur.cancelled,
          patientsSeen: k.patients_seen, newPatients: k.new_patients, newPatientsPrev: k.new_patients_prev,
          receivable,
          invoicedNamed: n(k.invoiced_named), invoicedGlobal: n(k.invoiced_global),
        },
        monthly: series,
        byMethod: byMethod.map((r) => ({ ...r, total: n(r.total) })),
        byProfessional: byProfessional.map((r) => ({ ...r, charged: n(r.charged) })),
        aging: aging.map((r) => ({ bucket: r.bucket, amount: n(r.amount), count: r.count })),
      };
    });
  }
}
