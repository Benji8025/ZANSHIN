import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess, clinicalBasis } from '../clinical/clinical.service';
import { documentParties, READ_ONLY_MSG, requireLicense, sha256 } from '../psychiatry/common';
import { fmt, Prescriber } from '../psychiatry/pdf';
import { documentPdf } from '../documents/document-pdf';
import { PsychometricsService } from './psychometrics.service';
import { createReportSchema, REPORT_FIELDS, ReportContent, reportContentSchema, updateReportSchema } from './evaluation.schemas';

export const REPORT_LABELS: Record<(typeof REPORT_FIELDS)[number], string> = {
  motivo: 'Motivo de la evaluación', antecedentes: 'Antecedentes relevantes', instrumentos: 'Instrumentos aplicados',
  resultados: 'Resultados', impresion: 'Impresión diagnóstica', conclusiones: 'Conclusiones', recomendaciones: 'Recomendaciones',
};

/** Lo que se firma: al firmar se guarda junto con el contenido y no vuelve a cambiar. */
interface SignedReport {
  v: 1; id: string; folio: string; signedAt: string; title: string; content: ReportContent;
  author: Prescriber; patient: { name: string; age?: string; sex?: string }; resultIds: string[];
}

@Injectable()
export class ReportsService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: CryptoService) {}

  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query(
        `SELECT r.id, r.title, r.status, r.folio, r.signed_at, r.created_at, r.updated_at, r.author_id,
                coalesce(pp.display_name, u.full_name) AS autor
           FROM evaluation_reports r JOIN users u ON u.id = r.author_id LEFT JOIN professional_profiles pp ON pp.user_id = r.author_id
          WHERE r.patient_id = $1 ORDER BY coalesce(r.signed_at, r.updated_at) DESC`, [patientId]);
      return { puedeEscribir: acc.equipo && actor.roles.some((r) => r === 'PSICOLOGIA' || r === 'PSIQUIATRIA'), informes: rows };
    });
  }

  get(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      const acc = await clinicalAccess(db, r.patient_id);
      const opened = this.open(r);
      await this.audit.log(db, { action: 'VIEW', entityType: 'evaluation_report', entityId: id, patientId: r.patient_id,
        accessBasis: r.author_id === actor.userId ? 'AUTOR' : clinicalBasis(actor, acc.equipo) });
      return {
        id, titulo: r.title, status: r.status, folio: r.folio, firmadoEn: r.signed_at, autor: r.autor, autorId: r.author_id,
        contenido: opened.content, pruebas: r.result_ids, integra: opened.integra, huella: r.content_hash,
        editable: r.status === 'BORRADOR' && r.author_id === actor.userId && acc.equipo,
      };
    });
  }

  create(actor: Actor, patientId: string, input: z.infer<typeof createReportSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo) throw new ForbiddenException(acc.anterior ? READ_ONLY_MSG : 'Solo el equipo tratante redacta informes');
      await PsychometricsService.validIds(db, patientId, input.resultIds);
      const id = randomUUID();
      await db.query(
        `INSERT INTO evaluation_reports (id, clinic_id, patient_id, author_id, title, content_enc, result_ids)
         VALUES ($1, app_clinic_id(), $2, app_user_id(), $3, $4, $5)`,
        [id, patientId, input.title, this.crypto.encrypt(JSON.stringify(input.content), `report:${id}`), input.resultIds]);
      return { id };
    });
  }

  update(actor: Actor, id: string, input: z.infer<typeof updateReportSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.loadOwnDraft(db, actor, id);
      if (input.resultIds) await PsychometricsService.validIds(db, r.patient_id, input.resultIds);
      await db.query(
        `UPDATE evaluation_reports SET title = coalesce($2, title), content_enc = coalesce($3, content_enc),
                result_ids = coalesce($4, result_ids) WHERE id = $1`,
        [id, input.title ?? null, input.content ? this.crypto.encrypt(JSON.stringify(input.content), `report:${id}`) : null, input.resultIds ?? null]);
      return { ok: true };
    });
  }

  remove(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.loadOwnDraft(db, actor, id);
      await db.query('DELETE FROM evaluation_reports WHERE id = $1', [id]);
      return { ok: true };
    });
  }

  /** Firmar: folio, copia completa con huella SHA-256; desde aquí es inmutable y lo ve el equipo. */
  sign(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.loadOwnDraft(db, actor, id);
      const { content } = this.open(r);
      if (!content.resultados.trim() || !content.conclusiones.trim()) {
        throw new BadRequestException('Para firmar, el informe necesita al menos resultados y conclusiones');
      }
      const parties = await documentParties(db, r.patient_id, actor.userId);
      requireLicense(parties.prescriber);
      const { rows: [{ folio }] } = await db.query<{ folio: string }>(`SELECT next_folio('EVA') AS folio`);
      const signed: SignedReport = { v: 1, id, folio, signedAt: new Date().toISOString(), title: r.title, content,
        author: parties.prescriber, patient: parties.patient, resultIds: r.result_ids };
      const json = JSON.stringify(signed);
      const hash = sha256(json);
      await db.query(
        `UPDATE evaluation_reports SET status = 'FIRMADA', signed_at = $2, folio = $3, content_hash = $4, content_enc = $5 WHERE id = $1`,
        [id, signed.signedAt, folio, hash, this.crypto.encrypt(json, `report:${id}`)]);
      await this.audit.log(db, { action: 'REPORT_SIGNED', entityType: 'evaluation_report', entityId: id, patientId: r.patient_id,
        accessBasis: 'AUTOR', details: { folio, huella: hash } });
      return { folio, huella: hash };
    });
  }

  pdf(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const r = await this.load(db, id);
      if (r.status !== 'FIRMADA') throw new ConflictException('Solo se imprimen informes firmados');
      const acc = await clinicalAccess(db, r.patient_id);
      const { signed, integra } = this.open(r);
      if (!integra || !signed) throw new ConflictException('El informe no coincide con su huella; no se puede imprimir. Avisa a Dirección.');
      const parties = await documentParties(db, r.patient_id, r.author_id);
      await this.audit.log(db, { action: 'REPORT_PRINTED', entityType: 'evaluation_report', entityId: id, patientId: r.patient_id,
        accessBasis: r.author_id === actor.userId ? 'AUTOR' : clinicalBasis(actor, acc.equipo), details: { folio: r.folio } });
      const buffer = await documentPdf({
        clinic: parties.clinic, kindLabel: 'INFORME DE EVALUACIÓN', folio: signed.folio, dateText: fmt(signed.signedAt, parties.tz),
        title: signed.title, author: signed.author,
        fields: [['Paciente', signed.patient.name], ['Edad', signed.patient.age], ['Sexo', signed.patient.sex]],
        sections: REPORT_FIELDS.map((f) => ({ heading: REPORT_LABELS[f], text: signed.content[f] })),
        signature: { kind: 'PROFESIONAL', signer: signed.author },
        footerText: `Informe ${signed.folio} · Confidencial · Huella ${r.content_hash.slice(0, 16)}`,
      });
      return { filename: `informe-${signed.folio}.pdf`, buffer };
    });
  }

  // -------------------------------------------------------------------
  private async load(db: Db, id: string) {
    const { rows: [r] } = await db.query(
      `SELECT r.*, coalesce(pp.display_name, u.full_name) AS autor
         FROM evaluation_reports r JOIN users u ON u.id = r.author_id LEFT JOIN professional_profiles pp ON pp.user_id = r.author_id
        WHERE r.id = $1`, [id]);
    if (!r) throw new NotFoundException('Informe no encontrado');
    return r;
  }

  private async loadOwnDraft(db: Db, actor: Actor, id: string) {
    const r = await this.load(db, id);
    if (r.author_id !== actor.userId) throw new ForbiddenException('Solo el autor modifica su informe');
    if (r.status === 'FIRMADA') throw new ConflictException('Un informe firmado no se puede modificar');
    const { rows: [{ ok }] } = await db.query('SELECT app_is_care_team($1) AS ok', [r.patient_id]);
    if (!ok) throw new ForbiddenException(READ_ONLY_MSG);
    return r;
  }

  private open(r: { id: string; status: string; content_enc: string; content_hash: string | null; folio: string | null }) {
    const json = this.crypto.decrypt(r.content_enc, `report:${r.id}`);
    if (r.status !== 'FIRMADA') return { content: reportContentSchema.parse(JSON.parse(json)), integra: true, signed: null };
    const signed = JSON.parse(json) as SignedReport;
    return { content: signed.content, signed, integra: sha256(json) === r.content_hash && signed.id === r.id && signed.folio === r.folio };
  }
}
