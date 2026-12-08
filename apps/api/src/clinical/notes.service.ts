import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbService, Db } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import type { Actor, RequestMeta } from '../common/actor';
import { clinicalAccess } from './clinical.service';
import { NOTE_KIND_LABEL, NOTE_KIND_ROLE, noteFields, type NoteKind } from '@clinica/permissions';
import { addendumSchema, createNoteSchema, NoteContent, noteContentSchema, updateNoteSchema } from './clinical.schemas';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Texto canónico que se firma: cualquier cambio posterior (en la base o en el cifrado) altera la huella. */
export function noteDigest(n: { id: string; patientId: string; authorId: string; sessionDate: string; kind: string; signedAt: string; content: NoteContent }) {
  const content = Object.fromEntries(noteFields(n.kind).map((f) => [f.key, n.content[f.key] ?? '']));
  return sha256(JSON.stringify({ v: 1, id: n.id, patientId: n.patientId, authorId: n.authorId, sessionDate: n.sessionDate,
    kind: n.kind, signedAt: n.signedAt, content }));
}
export function addendumDigest(a: { id: string; noteId: string; authorId: string; createdAt: string; text: string }) {
  return sha256(JSON.stringify({ v: 1, ...a }));
}

/** Deja el contenido con exactamente los campos de la plantilla del tipo de nota. */
export function normalizeContent(kind: string, content: NoteContent): NoteContent {
  const fields = noteFields(kind);
  const extra = Object.keys(content).filter((k) => !fields.some((f) => f.key === k));
  if (extra.length) throw new BadRequestException(`Campos que no son de la plantilla «${NOTE_KIND_LABEL[kind as NoteKind] ?? kind}»: ${extra.join(', ')}`);
  return Object.fromEntries(fields.map((f) => [f.key, (content[f.key] ?? '').trim()]));
}

function assertKindRole(actor: Actor, kind: string) {
  const role = NOTE_KIND_ROLE[kind as NoteKind];
  if (role && !actor.roles.includes(role)) {
    throw new ForbiddenException(`La ${NOTE_KIND_LABEL[kind as NoteKind].toLowerCase()} la redacta ${role === 'PSICOLOGIA' ? 'psicología' : 'psiquiatría'}`);
  }
}

const READ_ONLY_MSG = 'El paciente fue dado de alta o de baja: sus notas son de solo lectura para ti';

interface NoteRow {
  id: string; patient_id: string; author_id: string; appointment_id: string | null; session_date: string;
  kind: string; status: 'BORRADOR' | 'FIRMADA'; content_enc: string; content_hash: string | null; signed_at: Date | null;
  created_at: Date; updated_at: Date; autor: string; share_id: string | null;
}

@Injectable()
export class NotesService {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: CryptoService) {}

  /**
   * Notas del paciente que el usuario puede leer (las suyas, todas las firmadas si es
   * Dirección, o las que le compartieron). Solo metadatos: el contenido se abre una por una.
   */
  list(actor: Actor, patientId: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      const { rows } = await db.query(
        `SELECT n.id, n.session_date, n.kind, n.status, n.signed_at, n.created_at, n.updated_at, n.author_id,
                coalesce(pp.display_name, u.full_name) AS autor,
                (SELECT count(*)::int FROM note_addenda a WHERE a.note_id = n.id) AS adendas,
                CASE WHEN n.author_id = app_user_id() THEN 'AUTOR'
                     WHEN app_is('DIRECCION') THEN 'DIRECCION' ELSE 'CONCESION' END AS acceso
           FROM clinical_notes n
           JOIN users u ON u.id = n.author_id
           LEFT JOIN professional_profiles pp ON pp.user_id = n.author_id
          WHERE n.patient_id = $1
          ORDER BY n.session_date DESC, n.created_at DESC`, [patientId]);
      return { puedeEscribir: acc.equipo && actor.roles.some((r) => r === 'PSICOLOGIA' || r === 'PSIQUIATRIA'), notas: rows };
    });
  }

  get(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const n = await this.load(db, id);
      const content = this.decryptContent(n);
      const basis = n.author_id === actor.userId ? 'AUTOR' : n.share_id ? `CONCESION:${n.share_id}` : 'DIRECCION';
      await this.audit.log(db, { action: 'VIEW', entityType: 'clinical_note', entityId: id, patientId: n.patient_id, accessBasis: basis });
      const { rows: addenda } = await db.query(
        `SELECT a.id, a.author_id, a.content_enc, a.content_hash, a.created_at, coalesce(pp.display_name, u.full_name) AS autor
           FROM note_addenda a JOIN users u ON u.id = a.author_id LEFT JOIN professional_profiles pp ON pp.user_id = a.author_id
          WHERE a.note_id = $1 ORDER BY a.created_at`, [id]);
      const integra = n.status !== 'FIRMADA' || n.content_hash === noteDigest({
        id, patientId: n.patient_id, authorId: n.author_id, sessionDate: n.session_date, kind: n.kind,
        signedAt: n.signed_at!.toISOString(), content });
      const editable = n.status === 'BORRADOR' && n.author_id === actor.userId
        && (await db.query('SELECT app_is_care_team($1) AS ok', [n.patient_id])).rows[0].ok;
      return {
        id, pacienteId: n.patient_id, autorId: n.author_id, autor: n.autor, citaId: n.appointment_id,
        fechaSesion: n.session_date, tipo: n.kind, status: n.status, firmadaEn: n.signed_at,
        huella: n.content_hash, integra, creada: n.created_at, actualizada: n.updated_at,
        acceso: basis.split(':')[0], editable, contenido: content,
        adendas: addenda.map((a) => {
          const text = this.crypto.decrypt(a.content_enc, `addendum:${a.id}`);
          return { id: a.id, autor: a.autor, creada: a.created_at, texto: text,
            integra: a.content_hash === addendumDigest({ id: a.id, noteId: id, authorId: a.author_id, createdAt: a.created_at.toISOString(), text }) };
        }),
      };
    });
  }

  create(actor: Actor, patientId: string, input: z.infer<typeof createNoteSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const acc = await clinicalAccess(db, patientId);
      if (!acc.equipo) throw new ForbiddenException(acc.anterior ? READ_ONLY_MSG : 'Solo el equipo tratante escribe notas de este paciente');
      await this.assertSessionDate(db, input.sessionDate);
      assertKindRole(actor, input.kind);
      const content = normalizeContent(input.kind, input.content);
      if (input.appointmentId) {
        const { rows: [a] } = await db.query(
          'SELECT 1 FROM appointments WHERE id = $1 AND patient_id = $2 AND professional_id = app_user_id()', [input.appointmentId, patientId]);
        if (!a) throw new BadRequestException('Esa cita no es tuya con este paciente');
      }
      const id = randomUUID();
      await db.query(
        `INSERT INTO clinical_notes (id, clinic_id, patient_id, author_id, appointment_id, session_date, kind, content_enc)
         VALUES ($1, app_clinic_id(), $2, app_user_id(), $3, $4, $5, $6)`,
        [id, patientId, input.appointmentId ?? null, input.sessionDate, input.kind, this.encryptContent(id, content)]);
      return { id };
    });
  }

  update(actor: Actor, id: string, input: z.infer<typeof updateNoteSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const n = await this.loadOwnDraft(db, actor, id);
      if (input.sessionDate) await this.assertSessionDate(db, input.sessionDate);
      const kind = input.kind ?? n.kind;
      if (input.kind) assertKindRole(actor, input.kind);
      // Cambiar entre plantillas distintas exige mandar el contenido de la nueva.
      let content = input.content ? normalizeContent(kind, input.content) : null;
      if (!content && noteFields(kind) !== noteFields(n.kind)) {
        if (Object.values(this.decryptContent(n)).some((v) => v)) {
          throw new BadRequestException('Esta nota usa otra plantilla: para cambiar el tipo, envía el contenido de la nueva o empieza otra nota');
        }
        content = normalizeContent(kind, {});
      }
      await db.query(
        `UPDATE clinical_notes SET session_date = coalesce($2::date, session_date), kind = coalesce($3::note_kind, kind),
                content_enc = coalesce($4, content_enc) WHERE id = $1`,
        [id, input.sessionDate ?? null, input.kind ?? null, content ? this.encryptContent(n.id, content) : null]);
      return { ok: true };
    });
  }

  remove(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      await this.loadOwnDraft(db, actor, id);
      await db.query('DELETE FROM clinical_notes WHERE id = $1', [id]);
      return { ok: true };
    });
  }

  /** Firmar: el contenido queda inmutable (D1) y se guarda su huella SHA-256. */
  sign(actor: Actor, id: string, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const n = await this.loadOwnDraft(db, actor, id);
      const content = this.decryptContent(n);
      if (!Object.values(content).some((v) => v.trim())) throw new BadRequestException('La nota está vacía');
      const signedAt = new Date();
      const hash = noteDigest({ id, patientId: n.patient_id, authorId: n.author_id, sessionDate: n.session_date,
        kind: n.kind, signedAt: signedAt.toISOString(), content });
      await db.query(`UPDATE clinical_notes SET status = 'FIRMADA', signed_at = $2, content_hash = $3 WHERE id = $1`, [id, signedAt, hash]);
      await this.audit.log(db, { action: 'NOTE_SIGNED', entityType: 'clinical_note', entityId: id, patientId: n.patient_id,
        accessBasis: 'AUTOR', details: { huella: hash } });
      return { firmadaEn: signedAt, huella: hash };
    });
  }

  addAddendum(actor: Actor, noteId: string, input: z.infer<typeof addendumSchema>, meta: RequestMeta) {
    return this.db.asActor(actor, meta, async (db) => {
      const n = await this.load(db, noteId);
      if (n.author_id !== actor.userId) throw new ForbiddenException('Solo el autor puede agregar adendas a su nota');
      if (n.status !== 'FIRMADA') throw new BadRequestException('Un borrador se edita directamente; las adendas son para notas firmadas');
      const { rows: [{ ok }] } = await db.query('SELECT app_is_care_team($1) AS ok', [n.patient_id]);
      if (!ok) throw new ForbiddenException(READ_ONLY_MSG);
      const id = randomUUID();
      const createdAt = new Date();
      await db.query(
        `INSERT INTO note_addenda (id, clinic_id, note_id, patient_id, author_id, content_enc, content_hash, created_at)
         VALUES ($1, app_clinic_id(), $2, $3, app_user_id(), $4, $5, $6)`,
        [id, noteId, n.patient_id, this.crypto.encrypt(input.text, `addendum:${id}`),
         addendumDigest({ id, noteId, authorId: actor.userId, createdAt: createdAt.toISOString(), text: input.text }), createdAt]);
      return { id };
    });
  }

  // -------------------------------------------------------------------
  private async load(db: Db, id: string): Promise<NoteRow> {
    const { rows: [n] } = await db.query<NoteRow>(
      `SELECT n.*, coalesce(pp.display_name, u.full_name) AS autor,
              CASE WHEN n.author_id <> app_user_id() THEN app_share_for_note(n.id, n.patient_id, n.author_id) END AS share_id
         FROM clinical_notes n JOIN users u ON u.id = n.author_id LEFT JOIN professional_profiles pp ON pp.user_id = n.author_id
        WHERE n.id = $1`, [id]);
    if (!n) throw new NotFoundException('Nota no encontrada');   // inexistente o sin permiso: misma respuesta
    return n;
  }

  private async loadOwnDraft(db: Db, actor: Actor, id: string) {
    const n = await this.load(db, id);
    if (n.author_id !== actor.userId) throw new ForbiddenException('Solo el autor modifica su nota');
    if (n.status === 'FIRMADA') throw new ForbiddenException('Una nota firmada no se puede modificar ni borrar; agrega una adenda');
    const { rows: [{ ok }] } = await db.query('SELECT app_is_care_team($1) AS ok', [n.patient_id]);
    if (!ok) throw new ForbiddenException(READ_ONLY_MSG);
    return n;
  }

  private async assertSessionDate(db: Db, date: string) {
    const { rows: [r] } = await db.query<{ ok: boolean }>(`SELECT $1::date <= current_date AND $1::date > current_date - 366 AS ok`, [date]);
    if (!r.ok) throw new BadRequestException('La fecha de la sesión no puede ser futura ni de hace más de un año');
  }

  private encryptContent(id: string, content: NoteContent) {
    return this.crypto.encrypt(JSON.stringify(content), `note:${id}`);
  }
  private decryptContent(n: NoteRow): NoteContent {
    const raw = noteContentSchema.parse(JSON.parse(this.crypto.decrypt(n.content_enc, `note:${n.id}`)));
    return Object.fromEntries(noteFields(n.kind).map((f) => [f.key, raw[f.key] ?? '']));
  }
}
