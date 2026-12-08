import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess, clinicalBasis } from '../clinical/clinical.service';
import { assertPsychiatryTeam, documentParties, READ_ONLY_MSG, requireLicense, sha256 } from './common';
import { studyOrderPdf } from './pdf';
import { cancelSchema, MAX_FILE_BYTES, orderStudySchema, studyFileSchema, studyResultSchema } from './psychiatry.schemas';

interface StudyRow {
  id: string; patient_id: string; ordered_by: string; folio: string; kind: string; name: string; indication: string | null;
  fasting: boolean; status: 'SOLICITADO' | 'CON_RESULTADO' | 'CANCELADO'; ordered_at: Date; result_date: string | null;
  result_summary_enc: string | null; result_at: Date | null; cancelled_at: Date | null; cancel_reason: string | null;
  solicitado_por: string; resultado_por: string | null;
}

/** Firma de los primeros bytes: el tipo declarado debe coincidir con el contenido real. */
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
};
const MAX_FILES_PER_STUDY = 10;

/**
 * Estudios médicos: los solicita psiquiatría, el resultado lo registra cualquier
 * profesional del equipo actual y lo ve todo el equipo tratante (D5).
 */
@Injectable()
export class StudiesService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly notifications: NotificationsService,
  ) {}

  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query<StudyRow>(`${SELECT_STUDY} WHERE s.patient_id = $1 ORDER BY s.ordered_at DESC`, [patientId]);
      const { rows: files } = await db.query(
        `SELECT f.id, f.study_id, f.filename, f.mime_type, f.size_bytes, f.created_at, coalesce(pp.display_name, u.full_name) AS subido_por
           FROM study_files f JOIN users u ON u.id = f.uploaded_by LEFT JOIN professional_profiles pp ON pp.user_id = f.uploaded_by
          WHERE f.patient_id = $1 ORDER BY f.created_at`, [patientId]);
      await this.audit.log(db, { action: 'VIEW', entityType: 'medical_studies', entityId: patientId, patientId,
        accessBasis: clinicalBasis(actor, acc.equipo) });
      const isPsy = actor.roles.includes('PSIQUIATRIA');
      return {
        puedeSolicitar: acc.equipo && isPsy,
        puedeRegistrarResultado: acc.equipo,
        estudios: rows.map((s) => ({
          id: s.id, folio: s.folio, tipo: s.kind, nombre: s.name, indicacion: s.indication, ayuno: s.fasting, status: s.status,
          solicitado: { en: s.ordered_at, por: s.solicitado_por, id: s.ordered_by },
          resultado: s.result_at ? { fecha: s.result_date, registrado: s.result_at, por: s.resultado_por,
            resumen: s.result_summary_enc ? this.crypto.decrypt(s.result_summary_enc, `study:${s.id}`) : null } : null,
          cancelado: s.cancelled_at ? { en: s.cancelled_at, motivo: s.cancel_reason } : null,
          puedeCancelar: s.status === 'SOLICITADO' && (s.ordered_by === actor.userId || actor.roles.includes('DIRECCION')),
          archivos: files.filter((f) => f.study_id === s.id).map(({ study_id: _, ...f }) => f),
        })),
      };
    });
  }

  order(actor: Actor, patientId: string, input: z.infer<typeof orderStudySchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await assertPsychiatryTeam(db, actor, patientId);
      requireLicense((await documentParties(db, patientId, actor.userId)).prescriber);
      const { rows: [{ folio }] } = await db.query<{ folio: string }>(`SELECT next_folio('EST') AS folio`);
      const { rows: [s] } = await db.query(
        `INSERT INTO medical_studies (clinic_id, patient_id, ordered_by, folio, kind, name, indication, fasting)
         VALUES (app_clinic_id(), $1, app_user_id(), $2, $3, $4, $5, $6) RETURNING id, folio`,
        [patientId, folio, input.kind, input.name, input.indication ?? null, input.fasting]);
      return s;
    });
  }

  pdf(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      const acc = await clinicalAccess(db, s.patient_id);
      const parties = await documentParties(db, s.patient_id, s.ordered_by);
      await this.audit.log(db, { action: 'STUDY_ORDER_PRINTED', entityType: 'medical_study', entityId: id, patientId: s.patient_id,
        accessBasis: clinicalBasis(actor, acc.equipo), details: { folio: s.folio } });
      const buffer = await studyOrderPdf({
        folio: s.folio, orderedAt: s.ordered_at.toISOString(), clinic: parties.clinic, prescriber: parties.prescriber,
        patient: parties.patient, kind: s.kind, name: s.name, indication: s.indication ?? undefined, fasting: s.fasting,
      }, { tz: parties.tz, cancelled: s.cancelled_at ? { at: s.cancelled_at.toISOString(), reason: s.cancel_reason ?? '' } : undefined });
      return { filename: `estudio-${s.folio}.pdf`, buffer };
    });
  }

  result(actor: Actor, id: string, input: z.infer<typeof studyResultSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.loadWritable(db, id);
      if (s.status !== 'SOLICITADO') throw new ConflictException(s.status === 'CANCELADO' ? 'El estudio está cancelado' : 'El estudio ya tiene resultado');
      const { rows: [{ ok }] } = await db.query(
        `SELECT $1::date <= current_date AND $1::date >= $2::timestamptz::date - 30 AS ok`, [input.resultDate, s.ordered_at]);
      if (!ok) throw new BadRequestException('La fecha del resultado no puede ser futura ni muy anterior a la solicitud');
      await db.query(
        `UPDATE medical_studies SET status = 'CON_RESULTADO', result_date = $2, result_summary_enc = $3, result_by = app_user_id(), result_at = now()
          WHERE id = $1`, [id, input.resultDate, this.crypto.encrypt(input.summary, `study:${id}`)]);
      if (s.ordered_by !== actor.userId) {
        await this.notifications.notify(db, [s.ordered_by], { kind: 'STUDY_RESULT',
          title: `Hay resultado del estudio ${s.folio}`, link: `/pacientes/${s.patient_id}?seccion=estudios` });
      }
      return { ok: true };
    });
  }

  addFile(actor: Actor, id: string, input: z.infer<typeof studyFileSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.loadWritable(db, id);
      if (s.status === 'CANCELADO') throw new ConflictException('El estudio está cancelado');
      const data = Buffer.from(input.dataBase64, 'base64');
      if (!data.length || data.length > MAX_FILE_BYTES) throw new BadRequestException('El archivo debe pesar como máximo 10 MB');
      if (!MAGIC[input.mimeType](data)) throw new BadRequestException('El contenido del archivo no corresponde a un PDF, JPG o PNG');
      const { rows: [{ n }] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM study_files WHERE study_id = $1', [id]);
      if (n >= MAX_FILES_PER_STUDY) throw new BadRequestException(`Máximo ${MAX_FILES_PER_STUDY} archivos por estudio`);
      const fileId = randomUUID();
      await db.query(
        `INSERT INTO study_files (id, clinic_id, study_id, patient_id, filename, mime_type, size_bytes, sha256, content_enc, uploaded_by)
         VALUES ($1, app_clinic_id(), $2, $3, $4, $5, $6, $7, $8, app_user_id())`,
        [fileId, id, s.patient_id, input.filename.replace(/[\\/\u0000-\u001f]/g, '_'), input.mimeType, data.length, sha256(data),
         this.crypto.encryptBuffer(data, `studyfile:${fileId}`)]);
      return { id: fileId };
    });
  }

  file(actor: Actor, fileId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const { rows: [f] } = await db.query<{ patient_id: string; study_id: string; filename: string; mime_type: string; sha256: string; content_enc: Buffer }>(
        'SELECT patient_id, study_id, filename, mime_type, sha256, content_enc FROM study_files WHERE id = $1', [fileId]);
      if (!f) throw new NotFoundException('Archivo no encontrado');
      const acc = await clinicalAccess(db, f.patient_id);
      const data = this.crypto.decryptBuffer(f.content_enc, `studyfile:${fileId}`);
      if (sha256(data) !== f.sha256) throw new ConflictException('El archivo no coincide con su huella');
      await this.audit.log(db, { action: 'VIEW', entityType: 'study_file', entityId: fileId, patientId: f.patient_id,
        accessBasis: clinicalBasis(actor, acc.equipo), details: { estudio: f.study_id } });
      return { filename: f.filename, mimeType: f.mime_type, buffer: data };
    });
  }

  cancel(actor: Actor, id: string, input: z.infer<typeof cancelSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const s = await this.load(db, id);
      if (s.ordered_by !== actor.userId && !actor.roles.includes('DIRECCION')) {
        throw new ForbiddenException('Solo quien solicitó el estudio o Dirección pueden cancelarlo');
      }
      if (s.status !== 'SOLICITADO') throw new ConflictException(s.status === 'CANCELADO' ? 'El estudio ya estaba cancelado' : 'Un estudio con resultado no se cancela');
      const { rowCount } = await db.query(
        `UPDATE medical_studies SET status = 'CANCELADO', cancelled_at = now(), cancel_reason = $2 WHERE id = $1`, [id, input.reason]);
      if (!rowCount) throw new ForbiddenException(READ_ONLY_MSG);
      return { ok: true };
    });
  }

  // -------------------------------------------------------------------
  private async load(db: Db, id: string) {
    const { rows: [s] } = await db.query<StudyRow>(`${SELECT_STUDY} WHERE s.id = $1`, [id]);
    if (!s) throw new NotFoundException('Estudio no encontrado');
    return s;
  }

  /** Registrar resultados y archivos: cualquier profesional del equipo tratante actual. */
  private async loadWritable(db: Db, id: string) {
    const s = await this.load(db, id);
    const acc = await clinicalAccess(db, s.patient_id);
    if (!acc.equipo) throw new ForbiddenException(acc.anterior ? READ_ONLY_MSG : 'Solo el equipo tratante registra resultados');
    return s;
  }
}

const SELECT_STUDY = `
  SELECT s.*, coalesce(opp.display_name, ou.full_name) AS solicitado_por, coalesce(rpp.display_name, ru.full_name) AS resultado_por
    FROM medical_studies s
    JOIN users ou ON ou.id = s.ordered_by LEFT JOIN professional_profiles opp ON opp.user_id = s.ordered_by
    LEFT JOIN users ru ON ru.id = s.result_by LEFT JOIN professional_profiles rpp ON rpp.user_id = s.result_by`;
