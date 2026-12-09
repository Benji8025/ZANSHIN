import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { hasPermission } from '@clinica/permissions';
import { DbService } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import type { Actor, RequestMeta } from '../common/actor';
import { feeSettingsSchema, rateSchema, reportSchema } from './fees.schemas';

type In<S extends z.ZodType> = z.infer<S>;
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

/**
 * Honorarios: cada profesional recibe el porcentaje que define Dirección sobre el monto fijo de cada sesión
 * atendida (y, si así se configura, de las inasistencias cobradas). Una sesión cubierta por paquete vale el
 * precio del paquete entre su número de sesiones. El porcentaje tiene vigencia por fecha: cambiarlo no altera
 * meses anteriores. Se calcula sobre lo devengado; la columna «cobrado» es informativa.
 */
@Injectable()
export class FeesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  /** Profesionales con su porcentaje vigente e historial (Dirección). */
  rates(a: Actor, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: pros } = await db.query(
        `SELECT u.id, coalesce(pp.display_name, u.full_name) AS name, u.status,
                array(SELECT r.role::text FROM user_roles r WHERE r.user_id = u.id AND r.role IN ('PSICOLOGIA', 'PSIQUIATRIA') ORDER BY 1) AS roles
           FROM users u LEFT JOIN professional_profiles pp ON pp.user_id = u.id
          WHERE u.archived_at IS NULL AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role IN ('PSICOLOGIA', 'PSIQUIATRIA'))
          ORDER BY 2`);
      const { rows: hist } = await db.query(
        `SELECT r.id, r.user_id, r.pct, r.valid_from::text AS valid_from, r.note, r.created_at, u.full_name AS created_by
           FROM professional_fee_rates r JOIN users u ON u.id = r.created_by ORDER BY r.valid_from DESC`);
      const { rows: [c] } = await db.query(`SELECT fees_include_no_shows, timezone FROM clinics WHERE id = app_clinic_id()`);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: c.timezone }).format(new Date());
      return {
        includeNoShows: c.fees_include_no_shows,
        professionals: pros.map((p) => {
          const history = hist.filter((h) => h.user_id === p.id).map((h) => ({ ...h, pct: Number(h.pct) }));
          const current = history.find((h) => h.valid_from <= today);
          return { ...p, currentPct: current?.pct ?? null, scheduled: history.filter((h) => h.valid_from > today), history };
        }),
      };
    });
  }

  setRate(a: Actor, b: In<typeof rateSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const ok = await db.query(
        `SELECT 1 FROM users u WHERE u.id = $1 AND EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role IN ('PSICOLOGIA', 'PSIQUIATRIA'))`,
        [b.userId]);
      if (!ok.rowCount) throw new NotFoundException('Profesional no encontrado');
      // Misma fecha de inicio: se corrige el porcentaje (queda en la bitácora).
      const { rows: [r] } = await db.query(
        `INSERT INTO professional_fee_rates (clinic_id, user_id, pct, valid_from, note, created_by)
         VALUES (app_clinic_id(), $1, $2, $3, $4, app_user_id())
         ON CONFLICT (user_id, valid_from) DO UPDATE SET pct = EXCLUDED.pct, note = EXCLUDED.note, created_by = EXCLUDED.created_by, created_at = now()
         RETURNING id`, [b.userId, b.pct, b.validFrom, b.note ?? null]);
      await this.audit.log(db, { action: 'FEE_RATE_SET', entityType: 'user', entityId: b.userId, details: { pct: b.pct, validFrom: b.validFrom } });
      return { id: r.id };
    });
  }

  deleteRate(a: Actor, id: string, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(`DELETE FROM professional_fee_rates WHERE id = $1 RETURNING user_id, pct, valid_from::text`, [id]);
      if (!r) throw new NotFoundException('Porcentaje no encontrado');
      await this.audit.log(db, { action: 'FEE_RATE_DELETED', entityType: 'user', entityId: r.user_id, details: { pct: Number(r.pct), validFrom: r.valid_from } });
      return { ok: true };
    });
  }

  updateSettings(a: Actor, b: In<typeof feeSettingsSchema>, m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => {
      await db.query(`UPDATE clinics SET fees_include_no_shows = $1 WHERE id = app_clinic_id()`, [b.includeNoShows]);
      await this.audit.log(db, { action: 'FEE_SETTINGS_UPDATED', entityType: 'clinic', entityId: a.clinicId, details: { ...b } });
      return b;
    });
  }

  /** Honorarios del mes: Dirección ve a todos (o a uno); cada profesional, solo lo suyo (lo garantiza fee_lines). */
  report(a: Actor, q: In<typeof reportSchema>, m: RequestMeta) {
    const all = hasPermission(a.roles, 'fees:manage');
    if (q.userId && !all && q.userId !== a.userId) throw new BadRequestException('Solo puedes ver tus honorarios');
    const userId = all ? q.userId ?? null : a.userId;
    const [y, mo] = q.month.split('-').map(Number);
    const from = `${q.month}-01`, to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    return this.db.asActor(a, m, async (db) => {
      const { rows } = await db.query(
        `SELECT f.*, f.service_date::text AS date, coalesce(pp.display_name, u.full_name) AS professional
           FROM fee_lines($1, $2) f JOIN users u ON u.id = f.professional_id LEFT JOIN professional_profiles pp ON pp.user_id = f.professional_id
          WHERE $3::uuid IS NULL OR f.professional_id = $3 ORDER BY professional, f.service_date, f.patient_name`, [from, to, userId]);
      const { rows: [c] } = await db.query(`SELECT fees_include_no_shows FROM clinics WHERE id = app_clinic_id()`);
      const lines = rows.map((r) => ({
        chargeId: r.charge_id, professionalId: r.professional_id, professional: r.professional, date: r.date, kind: r.kind,
        patient: r.patient_name, description: r.description, base: n(r.base), pct: r.pct === null ? null : Number(r.pct),
        fee: r.fee === null ? null : n(r.fee), collected: n(r.collected), byPackage: r.by_package,
      }));
      const byPro = new Map<string, { professionalId: string; professional: string; sessions: number; noShows: number; base: number; fee: number;
        collected: number; missingRate: number; pcts: Set<number> }>();
      for (const l of lines) {
        const s = byPro.get(l.professionalId) ?? { professionalId: l.professionalId, professional: l.professional, sessions: 0, noShows: 0, base: 0, fee: 0,
          collected: 0, missingRate: 0, pcts: new Set<number>() };
        if (l.kind === 'SESION') s.sessions++; else s.noShows++;
        s.base = n(s.base + l.base); s.collected = n(s.collected + l.collected);
        if (l.fee === null) s.missingRate++; else { s.fee = n(s.fee + l.fee); s.pcts.add(l.pct!); }
        byPro.set(l.professionalId, s);
      }
      const summary = [...byPro.values()].map(({ pcts, ...s }) => ({ ...s, pcts: [...pcts].sort((x, y) => x - y) }));
      return {
        month: q.month, includeNoShows: c.fees_include_no_shows, own: !all, summary, lines,
        totals: { base: n(summary.reduce((s, x) => s + x.base, 0)), fee: n(summary.reduce((s, x) => s + x.fee, 0)),
          sessions: summary.reduce((s, x) => s + x.sessions, 0), noShows: summary.reduce((s, x) => s + x.noShows, 0) },
      };
    });
  }

  async csv(a: Actor, q: In<typeof reportSchema>, m: RequestMeta) {
    const r = await this.report(a, q, m);
    await this.db.asActor(a, m, (db) => this.audit.log(db, { action: 'FEE_REPORT_EXPORTED', entityType: 'clinic', entityId: a.clinicId,
      details: { month: q.month, userId: q.userId ?? (r.own ? a.userId : null) } }));
    const cell = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Profesional', 'Fecha', 'Tipo', 'Paciente', 'Concepto', 'Base', 'Porcentaje', 'Honorario', 'Cobrado', 'Por paquete'];
    const body = r.lines.map((l) => [l.professional, l.date, l.kind === 'SESION' ? 'Sesión' : 'Inasistencia', l.patient, l.description,
      l.base.toFixed(2), l.pct ?? 'sin definir', l.fee?.toFixed(2) ?? '', l.collected.toFixed(2), l.byPackage ? 'sí' : 'no']);
    const text = '﻿' + [head, ...body].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
    return { filename: `Honorarios ${q.month}.csv`, buffer: Buffer.from(text, 'utf8') };
  }
}
