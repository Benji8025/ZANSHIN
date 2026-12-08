import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { DbService } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { RequirePermissions } from '../policy/policy.decorators';
import { CurrentActor, Meta } from '../common/request-meta';
import type { Actor, RequestMeta } from '../common/actor';
import { ZodPipe } from '../common/zod.pipe';
import { clinicSchema } from '../psychiatry/psychiatry.schemas';

const uuid = new ParseUUIDPipe();
// Los esquemas de edición (PATCH) no llevan valores por defecto: en zod 4, `.partial()` los
// conserva y una edición parcial (p. ej. solo el precio) reactivaría o desmarcaría campos.
const roomPatch = z.object({ name: z.string().trim().min(1).max(80), active: z.boolean() }).partial();
const roomSchema = roomPatch.required({ name: true }).extend({ active: z.boolean().default(true) });
const servicePatch = z.object({
  name: z.string().trim().min(2).max(120),
  discipline: z.enum(['PSICOLOGIA', 'PSIQUIATRIA']),
  durationMinutes: z.number().int().min(10).max(240),
  isFirstVisit: z.boolean(),
  priceMxn: z.number().nonnegative().max(1_000_000).nullable(),
  /** Facturación: clave de producto o servicio del SAT e IVA; null = la de la clínica. */
  satProductKey: z.string().regex(/^\d{8}$/, 'La clave SAT tiene 8 dígitos').nullable(),
  tax: z.enum(['IVA16', 'EXENTO']).nullable(),
  active: z.boolean(),
}).partial();
const serviceSchema = servicePatch.required({ name: true, discipline: true, durationMinutes: true })
  .extend({ isFirstVisit: z.boolean().default(false), active: z.boolean().default(true) });
const templateSchema = z.object({ body: z.string().trim().min(10).max(1000), active: z.boolean().default(true) });

/** Catálogos de la clínica: lectura para todo el personal, edición solo Dirección. */
@Controller()
export class CatalogController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  /** Datos de la clínica que se imprimen en recetas y solicitudes. */
  @Get('clinic')
  clinic(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      'SELECT name, legal_name, rfc, address, phone, email, timezone FROM clinics WHERE id = app_clinic_id()')).rows[0]);
  }

  @Put('clinic')
  @RequirePermissions('settings:manage')
  updateClinic(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(clinicSchema)) b: z.infer<typeof clinicSchema>) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [c] } = await db.query(
        `UPDATE clinics SET name = $1, legal_name = $2, rfc = $3, address = $4, phone = $5, email = $6 WHERE id = app_clinic_id()
         RETURNING name, legal_name, rfc, address, phone, email, timezone`,
        [b.name, b.legalName ?? null, b.rfc ?? null, b.address ?? null, b.phone ?? null, b.email ?? null]);
      await this.audit.log(db, { action: 'CLINIC_UPDATED', entityType: 'clinic', entityId: a.clinicId });
      return c;
    });
  }

  @Get('rooms')
  rooms(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.db.asActor(a, m, async (db) =>
      (await db.query('SELECT id, name, active FROM rooms ORDER BY active DESC, name')).rows);
  }

  @Post('rooms')
  @RequirePermissions('catalogs:manage')
  createRoom(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(roomSchema)) b: z.infer<typeof roomSchema>) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      'INSERT INTO rooms (clinic_id, name, active) VALUES ($1,$2,$3) RETURNING id, name, active',
      [a.clinicId, b.name, b.active])).rows[0]);
  }

  @Patch('rooms/:id')
  @RequirePermissions('catalogs:manage')
  updateRoom(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
             @Body(new ZodPipe(roomPatch)) b: z.infer<typeof roomPatch>) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(
        'UPDATE rooms SET name = coalesce($2, name), active = coalesce($3, active) WHERE id = $1 RETURNING id, name, active',
        [id, b.name ?? null, b.active ?? null]);
      if (!r) throw new NotFoundException('Consultorio no encontrado');
      return r;
    });
  }

  @Get('service-types')
  services(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      `SELECT id, name, discipline, duration_minutes, is_first_visit, price_mxn, sat_product_key, tax, active
         FROM service_types ORDER BY active DESC, discipline, name`)).rows);
  }

  @Post('service-types')
  @RequirePermissions('catalogs:manage')
  createService(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Body(new ZodPipe(serviceSchema)) b: z.infer<typeof serviceSchema>) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      `INSERT INTO service_types (clinic_id, name, discipline, duration_minutes, is_first_visit, price_mxn, active, sat_product_key, tax)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [a.clinicId, b.name, b.discipline, b.durationMinutes, b.isFirstVisit, b.priceMxn ?? null, b.active, b.satProductKey ?? null, b.tax ?? null])).rows[0]);
  }

  @Patch('service-types/:id')
  @RequirePermissions('catalogs:manage')
  updateService(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
                @Body(new ZodPipe(servicePatch)) b: z.infer<typeof servicePatch>) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(
        `UPDATE service_types SET name = coalesce($2, name), duration_minutes = coalesce($3, duration_minutes),
            is_first_visit = coalesce($4, is_first_visit),
            price_mxn = CASE WHEN $5::boolean THEN $6 ELSE price_mxn END, active = coalesce($7, active),
            sat_product_key = CASE WHEN $8::boolean THEN $9 ELSE sat_product_key END,
            tax = CASE WHEN $10::boolean THEN $11::tax_treatment ELSE tax END
          WHERE id = $1 RETURNING *`,
        [id, b.name ?? null, b.durationMinutes ?? null, b.isFirstVisit ?? null, b.priceMxn !== undefined, b.priceMxn ?? null, b.active ?? null,
         b.satProductKey !== undefined, b.satProductKey ?? null, b.tax !== undefined, b.tax ?? null]);
      if (!r) throw new NotFoundException('Servicio no encontrado');
      return r;
    });
  }

  @Get('message-templates')
  @RequirePermissions('reminders:manage', 'templates:manage')
  templates(@CurrentActor() a: Actor, @Meta() m: RequestMeta) {
    return this.db.asActor(a, m, async (db) => (await db.query(
      'SELECT id, code, channel, body, active, updated_at FROM message_templates ORDER BY code, channel')).rows);
  }

  @Put('message-templates/:id')
  @RequirePermissions('templates:manage')
  updateTemplate(@CurrentActor() a: Actor, @Meta() m: RequestMeta, @Param('id', uuid) id: string,
                 @Body(new ZodPipe(templateSchema)) b: z.infer<typeof templateSchema>) {
    return this.db.asActor(a, m, async (db) => {
      const { rows: [r] } = await db.query(
        'UPDATE message_templates SET body = $2, active = $3, updated_at = now() WHERE id = $1 RETURNING *', [id, b.body, b.active]);
      if (!r) throw new NotFoundException('Plantilla no encontrada');
      return r;
    });
  }
}
