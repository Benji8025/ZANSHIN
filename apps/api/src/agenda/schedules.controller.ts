import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { hasPermission } from '@clinica/permissions';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';

const uuid = new ParseUUIDPipe();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato HH:MM');
const slotSchema = z.object({
  weekday: z.number().int().min(1).max(7),
  startTime: hhmm,
  endTime: hhmm,
  modality: z.enum(['PRESENCIAL', 'EN_LINEA']).nullable().default(null),
  roomId: z.uuid().nullable().default(null),
}).refine((s) => s.endTime > s.startTime, { message: 'La hora de fin debe ser posterior al inicio' });
const weekSchema = z.object({ slots: z.array(slotSchema).max(50), validFrom: z.iso.date().optional() });
const blockSchema = z.object({
  professionalId: z.uuid(),
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  kind: z.enum(['DESCANSO', 'VACACIONES', 'CAPACITACION', 'PERSONAL', 'OTRO']).default('OTRO'),
  reason: z.string().trim().max(200).optional(),
}).refine((b) => new Date(b.end) > new Date(b.start), { message: 'El fin debe ser posterior al inicio' });
const rangeSchema = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  professionalId: z.uuid().optional(),
});

/** Solo Recepción/Dirección gestionan agendas ajenas; cada profesional la suya. */
export function assertCanManageAgendaOf(actor: Actor, professionalId: string) {
  if (hasPermission(actor.roles, 'agenda:manage_all')) return;
  if (hasPermission(actor.roles, 'agenda:manage_own') && professionalId === actor.userId) return;
  throw new ForbiddenException('Solo puedes gestionar tu propia agenda');
}

@Controller()
export class SchedulesController {
  constructor(private readonly db: DbService) {}

  /** Horario semanal vigente. Todo el personal lo puede consultar (para agendar). */
  @Get('schedules')
  list(@CurrentActor() a: Actor, @Meta() m: RequestMeta,
       @Query(new ZodPipe(z.object({ professionalId: z.uuid().optional() }))) q: { professionalId?: string }) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      `SELECT ws.id, ws.professional_id, ws.weekday, to_char(ws.start_time,'HH24:MI') AS start_time,
              to_char(ws.end_time,'HH24:MI') AS end_time, ws.modality, ws.room_id, r.name AS room, ws.valid_from, ws.valid_to
         FROM work_schedules ws LEFT JOIN rooms r ON r.id = ws.room_id
        WHERE ws.archived_at IS NULL AND (ws.valid_to IS NULL OR ws.valid_to >= current_date)
          AND ($1::uuid IS NULL OR ws.professional_id = $1)
        ORDER BY ws.professional_id, ws.weekday, ws.start_time`, [q.professionalId ?? null])).rows);
  }

  /** Reemplaza el horario semanal de un profesional a partir de una fecha (por defecto hoy). */
  @Put('schedules/:professionalId')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  replace(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('professionalId', uuid) professionalId: string,
          @Body(new ZodPipe(weekSchema)) b: z.infer<typeof weekSchema>) {
    assertCanManageAgendaOf(a, professionalId);
    const byDay = new Map<number, { s: string; e: string }[]>();
    for (const s of b.slots) {
      const day = byDay.get(s.weekday) ?? [];
      if (day.some((x) => s.startTime < x.e && x.s < s.endTime)) {
        throw new BadRequestException('Hay bloques de horario que se enciman el mismo día');
      }
      day.push({ s: s.startTime, e: s.endTime });
      byDay.set(s.weekday, day);
    }
    return this.db.asActor(a, m, async (db) => {
      const { rowCount } = await db.query(
        `SELECT 1 FROM professional_profiles WHERE user_id = $1`, [professionalId]);
      if (!rowCount) throw new NotFoundException('Profesional no encontrado');
      const from = b.validFrom ?? new Date().toISOString().slice(0, 10);
      // Los horarios anteriores se cierran (no se borran) para conservar el historial.
      await db.query(
        `UPDATE work_schedules SET valid_to = ($2::date - 1)
          WHERE professional_id = $1 AND archived_at IS NULL AND (valid_to IS NULL OR valid_to >= $2::date) AND valid_from < $2::date`,
        [professionalId, from]);
      await db.query(
        `UPDATE work_schedules SET archived_at = now()
          WHERE professional_id = $1 AND archived_at IS NULL AND valid_from >= $2::date`, [professionalId, from]);
      for (const s of b.slots) {
        await db.query(
          `INSERT INTO work_schedules (clinic_id, professional_id, weekday, start_time, end_time, modality, room_id, valid_from, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [a.clinicId, professionalId, s.weekday, s.startTime, s.endTime, s.modality, s.roomId, from, a.userId]);
      }
      return { ok: true, vigenteDesde: from, bloques: b.slots.length };
    });
  }

  @Get('blocks')
  blocks(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Query(new ZodPipe(rangeSchema)) q: z.infer<typeof rangeSchema>) {
    const seesReasons = hasPermission(a.roles, 'agenda:read_all');
    return this.db.asActor(a, m, async (db) => (await db.query(
      `SELECT id, professional_id, lower(period) AS start, upper(period) AS "end", kind,
              CASE WHEN $4 OR professional_id = $5 THEN reason END AS reason
         FROM schedule_blocks
        WHERE archived_at IS NULL AND period && tstzrange($1, $2) AND ($3::uuid IS NULL OR professional_id = $3)
        ORDER BY lower(period)`,
      [q.from, q.to, q.professionalId ?? null, seesReasons, a.userId])).rows);
  }

  @Post('blocks')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  createBlock(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(blockSchema)) b: z.infer<typeof blockSchema>) {
    assertCanManageAgendaOf(a, b.professionalId);
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(
        `INSERT INTO schedule_blocks (clinic_id, professional_id, period, kind, reason, created_by)
         VALUES ($1,$2,tstzrange($3,$4),$5,$6,$7) RETURNING id`,
        [a.clinicId, b.professionalId, b.start, b.end, b.kind, b.reason ?? null, a.userId]);
      // Avisar de citas vigentes que quedan dentro del bloqueo (no se cancelan solas).
      const { rows: conflicts } = await db.query(
        `SELECT id, lower(period) AS start FROM appointments
          WHERE professional_id = $1 AND status IN ('PROGRAMADA','CONFIRMADA') AND period && tstzrange($2,$3)`,
        [b.professionalId, b.start, b.end]);
      return { id: r.id, citasEnConflicto: conflicts };
    });
  }

  @Delete('blocks/:id')
  @RequirePermissions('agenda:manage_all', 'agenda:manage_own')
  removeBlock(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query('SELECT professional_id FROM schedule_blocks WHERE id = $1 AND archived_at IS NULL', [id]);
      if (!r) throw new NotFoundException('Bloqueo no encontrado');
      assertCanManageAgendaOf(a, r.professional_id);
      await db.query('UPDATE schedule_blocks SET archived_at = now() WHERE id = $1', [id]);
      return { ok: true };
    });
  }
}
