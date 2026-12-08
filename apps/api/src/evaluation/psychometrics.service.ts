import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess, clinicalBasis } from '../clinical/clinical.service';
import { decodeUpload, uploadSchema } from '../common/files';
import { READ_ONLY_MSG, sha256 } from '../psychiatry/common';
import { FLAG_LABELS, INSTRUMENTS, score } from './instruments';
import { createResultSchema, voidSchema } from './evaluation.schemas';

interface ResultData {
  answers?: number[];
  notes?: string;
  subscales?: { name: string; score: string; severity?: string }[];
  interpretation?: string;
}

/**
 * Resultados de pruebas: los aplica un clínico del equipo actual, los ve todo el
 * equipo tratante y Dirección (D5). No se editan; se anulan con motivo.
 */
@Injectable()
export class PsychometricsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly notifications: NotificationsService,
  ) {}

  instruments() {
    return Object.values(INSTRUMENTS).map(({ flags: _, ...i }) => i);
  }

  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query(
        `SELECT r.*, coalesce(pp.display_name, u.full_name) AS aplicada_por, coalesce(vpp.display_name, vu.full_name) AS anulada_por
           FROM psychometric_results r
           JOIN users u ON u.id = r.administered_by LEFT JOIN professional_profiles pp ON pp.user_id = r.administered_by
           LEFT JOIN users vu ON vu.id = r.voided_by LEFT JOIN professional_profiles vpp ON vpp.user_id = r.voided_by
          WHERE r.patient_id = $1 ORDER BY r.administered_on DESC, r.created_at DESC`, [patientId]);
      const { rows: files } = await db.query(
        `SELECT id, result_id, filename, mime_type, size_bytes, created_at FROM psychometric_files WHERE patient_id = $1 ORDER BY created_at`, [patientId]);
      await this.audit.log(db, { action: 'VIEW', entityType: 'psychometric_results', entityId: patientId, patientId,
        accessBasis: clinicalBasis(actor, acc.equipo) });
      return {
        puedeAplicar: acc.equipo && actor.roles.some((r) => r === 'PSICOLOGIA' || r === 'PSIQUIATRIA'),
        resultados: rows.map((r) => {
          const data = JSON.parse(this.crypto.decrypt(r.data_enc, `psychometric:${r.id}`)) as ResultData;
          const inst = INSTRUMENTS[r.instrument];
          let tone: string | null = null;
          if (inst && data.answers) { try { tone = score(inst, data.answers).tone; } catch { /* instrumento cambió */ } }
          return {
            id: r.id, instrumento: r.instrument, nombre: r.instrument_name, fecha: r.administered_on,
            puntaje: r.total_score === null ? null : Number(r.total_score), minimo: inst?.minScore ?? 0, maximo: inst?.maxScore ?? null,
            severidad: r.severity, tono: tone,
            alertas: (r.flags as string[]).map((f) => FLAG_LABELS[f] ?? f),
            respuestas: data.answers ?? null, notas: data.notes ?? null, subescalas: data.subscales ?? [],
            interpretacion: data.interpretation ?? null, aplicadaPor: r.aplicada_por, aplicadaPorId: r.administered_by,
            status: r.status, anulada: r.voided_at ? { en: r.voided_at, por: r.anulada_por, motivo: r.void_reason } : null,
            archivos: files.filter((f) => f.result_id === r.id).map(({ result_id: _, ...f }) => f),
          };
        }),
      };
    });
  }

  create(actor: Actor, patientId: string, input: z.infer<typeof createResultSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo) throw new ForbiddenException(acc.anterior ? READ_ONLY_MSG : 'Solo el equipo tratante aplica pruebas');
      const { rows: [{ ok }] } = await db.query(
        `SELECT $1::date <= current_date AND $1::date > current_date - 366 AS ok`, [input.administeredOn]);
      if (!ok) throw new BadRequestException('La fecha de aplicación no puede ser futura ni de hace más de un año');

      const id = randomUUID();
      let code: string, name: string, total: number | null, severity: string | null, flags: string[] = [], data: ResultData;
      if (input.mode === 'CALIFICADA') {
        const inst = INSTRUMENTS[input.instrument];
        if (!inst) throw new BadRequestException('Instrumento desconocido');
        let scored;
        try { scored = score(inst, input.answers); } catch (e) { throw new BadRequestException((e as Error).message); }
        ({ total, severity, flags } = scored);
        code = inst.code; name = inst.name.split(' · ')[0];
        data = { answers: input.answers, notes: input.notes, subscales: scored.subscales.map((x) => ({ name: x.name, score: x.score, severity: x.severity })) };
      } else {
        code = 'OTRA'; name = input.instrumentName; total = input.totalScore ?? null; severity = input.classification ?? null;
        data = { subscales: input.subscales, interpretation: input.interpretation };
      }
      await db.query(
        `INSERT INTO psychometric_results (id, clinic_id, patient_id, administered_by, instrument, instrument_name, administered_on,
                                           total_score, severity, flags, data_enc)
         VALUES ($1, app_clinic_id(), $2, app_user_id(), $3, $4, $5, $6, $7, $8, $9)`,
        [id, patientId, code, name, input.administeredOn, total, severity, flags, this.crypto.encrypt(JSON.stringify(data), `psychometric:${id}`)]);

      // Alerta al resto del equipo actual, sin contenido clínico en el aviso.
      if (flags.length) {
        const { rows: team } = await db.query<{ professional_id: string }>(
          `SELECT professional_id FROM care_assignments WHERE patient_id = $1 AND ended_on IS NULL AND professional_id <> app_user_id()`, [patientId]);
        await this.notifications.notify(db, team.map((t) => t.professional_id), { kind: 'RESULT_ALERT',
          title: `Hay un resultado de prueba de ${acc.nombre} que requiere tu revisión`, link: `/pacientes/${patientId}?seccion=evaluacion` });
      }
      return { id, puntaje: total, severidad: severity, alertas: flags.map((f) => FLAG_LABELS[f] ?? f) };
    });
  }

  void(actor: Actor, id: string, input: z.infer<typeof voidSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query('SELECT administered_by, status FROM psychometric_results WHERE id = $1', [id]);
      if (!r) throw new NotFoundException('Resultado no encontrado');
      if (r.administered_by !== actor.userId && !actor.roles.includes('DIRECCION')) {
        throw new ForbiddenException('Solo quien aplicó la prueba o Dirección pueden anularla');
      }
      if (r.status !== 'VALIDA') throw new ConflictException('El resultado ya estaba anulado');
      await db.query(
        `UPDATE psychometric_results SET status = 'ANULADA', voided_at = now(), voided_by = app_user_id(), void_reason = $2 WHERE id = $1`,
        [id, input.reason]);
      return { ok: true };
    });
  }

  addFile(actor: Actor, id: string, input: z.infer<typeof uploadSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [r] } = await db.query<{ patient_id: string; status: string }>('SELECT patient_id, status FROM psychometric_results WHERE id = $1', [id]);
      if (!r) throw new NotFoundException('Resultado no encontrado');
      const acc = await clinicalAccess(db, r.patient_id);
      if (!acc.equipo) throw new ForbiddenException(READ_ONLY_MSG);
      if (r.status !== 'VALIDA') throw new ConflictException('El resultado está anulado');
      const { data, filename } = decodeUpload(input);
      const { rows: [{ n }] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM psychometric_files WHERE result_id = $1', [id]);
      if (n >= 10) throw new BadRequestException('Máximo 10 archivos por resultado');
      const fileId = randomUUID();
      await db.query(
        `INSERT INTO psychometric_files (id, clinic_id, result_id, patient_id, filename, mime_type, size_bytes, sha256, content_enc, uploaded_by)
         VALUES ($1, app_clinic_id(), $2, $3, $4, $5, $6, $7, $8, app_user_id())`,
        [fileId, id, r.patient_id, filename, input.mimeType, data.length, sha256(data), this.crypto.encryptBuffer(data, `psychfile:${fileId}`)]);
      return { id: fileId };
    });
  }

  file(actor: Actor, fileId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [f] } = await db.query('SELECT * FROM psychometric_files WHERE id = $1', [fileId]);
      if (!f) throw new NotFoundException('Archivo no encontrado');
      const acc = await clinicalAccess(db, f.patient_id);
      const data = this.crypto.decryptBuffer(f.content_enc, `psychfile:${fileId}`);
      if (sha256(data) !== f.sha256) throw new ConflictException('El archivo no coincide con su huella');
      await this.audit.log(db, { action: 'VIEW', entityType: 'psychometric_file', entityId: fileId, patientId: f.patient_id,
        accessBasis: clinicalBasis(actor, acc.equipo) });
      return { filename: f.filename as string, mimeType: f.mime_type as string, buffer: data };
    });
  }

  /** Resultados válidos de un paciente, para respaldar un informe. */
  static async validIds(db: Db, patientId: string, ids: string[]) {
    if (!ids.length) return [];
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM psychometric_results WHERE patient_id = $1 AND status = 'VALIDA' AND id = ANY ($2::uuid[])`, [patientId, ids]);
    if (rows.length !== new Set(ids).size) throw new BadRequestException('Alguna de las pruebas no es de este paciente o está anulada');
    return ids;
  }
}
