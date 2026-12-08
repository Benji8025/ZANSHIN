-- =====================================================================
-- Fase 2: capa clínica compartida, notas de sesión (firma y adendas),
-- compartición de notas con aprobación de Dirección (D4) y avisos.
--
-- Quién ve qué:
--   * Ficha clínica y diagnósticos (capa compartida, D5): equipo tratante
--     actual y anterior (solo lectura, D11) + Dirección. Recepción nunca.
--   * Notas detalladas: su autor + Dirección (solo firmadas) + quien tenga
--     una concesión APROBADA y vigente. Los borradores solo los ve el autor.
--   * Una nota firmada no se modifica ni se borra (D1): se corrige con adendas.
-- Los textos clínicos se guardan cifrados por la API (AES-256-GCM); aquí
-- solo viajan como texto opaco.
-- =====================================================================

CREATE TYPE risk_level       AS ENUM ('SIN_RIESGO', 'BAJO', 'MODERADO', 'ALTO');
CREATE TYPE diagnosis_status AS ENUM ('EN_ESTUDIO', 'ACTIVO', 'EN_REMISION', 'RESUELTO', 'DESCARTADO');
CREATE TYPE note_status      AS ENUM ('BORRADOR', 'FIRMADA');
CREATE TYPE note_kind        AS ENUM ('PRIMERA_VEZ', 'SEGUIMIENTO', 'INTERCONSULTA', 'CRISIS', 'CIERRE', 'OTRA');
CREATE TYPE share_status     AS ENUM ('SOLICITADA', 'PROPUESTA', 'APROBADA', 'RECHAZADA', 'DECLINADA', 'REVOCADA');
CREATE TYPE share_scope      AS ENUM ('TODAS', 'SELECCION');

-- ---------------------------------------------------------------------
-- Capa clínica compartida
-- ---------------------------------------------------------------------
CREATE TABLE clinical_summaries (
  patient_id       uuid PRIMARY KEY REFERENCES patients(id),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  data_enc         text,                                   -- JSON cifrado (motivo, antecedentes, plan…)
  risk_level       risk_level NOT NULL DEFAULT 'SIN_RIESGO',
  risk_updated_at  timestamptz,
  risk_updated_by  uuid REFERENCES users(id),
  version          integer NOT NULL DEFAULT 1,             -- control de edición concurrente
  updated_by       uuid NOT NULL REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE diagnoses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics(id),
  patient_id    uuid NOT NULL REFERENCES patients(id),
  code          text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9.\-]{1,9}$'),   -- CIE-10 / CIE-11
  description   text NOT NULL CHECK (length(description) BETWEEN 3 AND 300),
  status        diagnosis_status NOT NULL DEFAULT 'ACTIVO',
  is_primary    boolean NOT NULL DEFAULT false,
  diagnosed_on  date NOT NULL DEFAULT current_date,
  resolved_on   date,
  diagnosed_by  uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz
);
CREATE INDEX ON diagnoses (patient_id);

-- ---------------------------------------------------------------------
-- Notas de sesión
-- ---------------------------------------------------------------------
CREATE TABLE clinical_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics(id),
  patient_id      uuid NOT NULL REFERENCES patients(id),
  author_id       uuid NOT NULL REFERENCES users(id),
  appointment_id  uuid REFERENCES appointments(id),
  session_date    date NOT NULL,
  kind            note_kind NOT NULL DEFAULT 'SEGUIMIENTO',
  status          note_status NOT NULL DEFAULT 'BORRADOR',
  content_enc     text NOT NULL,                 -- JSON cifrado con los campos de la plantilla
  content_hash    text,                          -- SHA-256 del contenido firmado (hex)
  signed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'FIRMADA') = (signed_at IS NOT NULL AND content_hash IS NOT NULL))
);
CREATE INDEX ON clinical_notes (patient_id, session_date DESC);
CREATE INDEX ON clinical_notes (author_id);
-- Una nota por cita y autor.
CREATE UNIQUE INDEX clinical_notes_one_per_appointment ON clinical_notes (appointment_id, author_id)
  WHERE appointment_id IS NOT NULL;

CREATE TABLE note_addenda (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics(id),
  note_id       uuid NOT NULL REFERENCES clinical_notes(id),
  patient_id    uuid NOT NULL REFERENCES patients(id),
  author_id     uuid NOT NULL REFERENCES users(id),
  content_enc   text NOT NULL,
  content_hash  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON note_addenda (note_id);

-- Firmada = inmutable. Los borradores solo cambian de contenido o pasan a firmados.
CREATE FUNCTION enforce_note_immutability() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'FIRMADA' THEN
      RAISE EXCEPTION 'Una nota firmada no se puede borrar; corrígela con una adenda'
        USING ERRCODE = '42501', CONSTRAINT = 'nota_firmada_inmutable';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'FIRMADA' THEN
    RAISE EXCEPTION 'Una nota firmada no se puede modificar; corrígela con una adenda'
      USING ERRCODE = '42501', CONSTRAINT = 'nota_firmada_inmutable';
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.author_id <> OLD.author_id OR NEW.clinic_id <> OLD.clinic_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'No se puede cambiar el paciente ni el autor de una nota' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER clinical_notes_immutable BEFORE UPDATE OR DELETE ON clinical_notes
  FOR EACH ROW EXECUTE FUNCTION enforce_note_immutability();

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION '% es de solo inserción', TG_TABLE_NAME USING ERRCODE = '42501'; END; $$;
CREATE TRIGGER note_addenda_append_only BEFORE UPDATE OR DELETE ON note_addenda
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------
-- Compartición de notas (D4)
--   SOLICITADA  (otro profesional pide las notas al autor)
--      → PROPUESTA (el autor define alcance y vigencia) | DECLINADA (el autor no acepta)
--   PROPUESTA  (o creada directamente por el autor)
--      → APROBADA | RECHAZADA (Dirección) | REVOCADA (el autor la retira)
--   APROBADA   → REVOCADA (autor o Dirección). Expira sola en valid_until.
-- ---------------------------------------------------------------------
CREATE TABLE note_shares (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  author_id        uuid NOT NULL REFERENCES users(id),    -- dueño de las notas
  grantee_id       uuid NOT NULL REFERENCES users(id),    -- quien recibe el acceso
  status           share_status NOT NULL,
  scope            share_scope,
  note_ids         uuid[],
  valid_until      timestamptz,
  requested_by     uuid NOT NULL REFERENCES users(id),
  request_reason   text CHECK (length(request_reason) <= 1000),
  proposal_reason  text CHECK (length(proposal_reason) <= 1000),
  proposed_at      timestamptz,
  decided_by       uuid REFERENCES users(id),
  decided_at       timestamptz,
  decision_reason  text CHECK (length(decision_reason) <= 1000),
  revoked_by       uuid REFERENCES users(id),
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (author_id <> grantee_id),
  CHECK (status = 'SOLICITADA' OR status = 'DECLINADA' OR (scope IS NOT NULL AND valid_until IS NOT NULL)),
  CHECK (scope IS DISTINCT FROM 'SELECCION' OR cardinality(note_ids) > 0)
);
CREATE INDEX ON note_shares (patient_id);
CREATE INDEX ON note_shares (grantee_id) WHERE status = 'APROBADA';
-- Una sola solicitud o propuesta abierta por (paciente, autor, receptor).
CREATE UNIQUE INDEX note_shares_one_open ON note_shares (patient_id, author_id, grantee_id)
  WHERE status IN ('SOLICITADA', 'PROPUESTA');

-- Transiciones válidas y quién puede hacerlas. La base lo impone aunque la API fallara.
CREATE FUNCTION enforce_share_transition() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  me uuid := app_user_id();
BEGIN
  IF (NEW.patient_id, NEW.author_id, NEW.grantee_id, NEW.requested_by, NEW.clinic_id, NEW.created_at)
     IS DISTINCT FROM (OLD.patient_id, OLD.author_id, OLD.grantee_id, OLD.requested_by, OLD.clinic_id, OLD.created_at) THEN
    RAISE EXCEPTION 'No se pueden cambiar las partes de una concesión' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'La concesión ya está en ese estado' USING ERRCODE = '23514', CONSTRAINT = 'share_transicion';
  END IF;
  IF NOT (
       (OLD.status = 'SOLICITADA' AND NEW.status IN ('PROPUESTA', 'DECLINADA') AND me = OLD.author_id)
    OR (OLD.status = 'PROPUESTA'  AND NEW.status IN ('APROBADA', 'RECHAZADA') AND app_is('DIRECCION') AND NEW.decided_by = me)
    OR (OLD.status = 'PROPUESTA'  AND NEW.status = 'REVOCADA' AND me = OLD.author_id)
    OR (OLD.status = 'APROBADA'   AND NEW.status = 'REVOCADA' AND (me = OLD.author_id OR app_is('DIRECCION')))
  ) THEN
    RAISE EXCEPTION 'Cambio de % a % no permitido', OLD.status, NEW.status
      USING ERRCODE = '42501', CONSTRAINT = 'share_transicion';
  END IF;
  -- Lo aprobado es exactamente lo propuesto.
  IF OLD.status = 'PROPUESTA' AND (NEW.scope, NEW.note_ids, NEW.valid_until) IS DISTINCT FROM (OLD.scope, OLD.note_ids, OLD.valid_until) THEN
    RAISE EXCEPTION 'Dirección aprueba o rechaza la propuesta tal como está' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER note_shares_transition BEFORE UPDATE ON note_shares
  FOR EACH ROW EXECUTE FUNCTION enforce_share_transition();
CREATE TRIGGER note_shares_no_delete BEFORE DELETE ON note_shares
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ¿Un usuario dado atiende hoy al paciente? (para validar a quién se comparte)
CREATE FUNCTION app_user_in_care_team(p_user uuid, p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM care_assignments
                  WHERE patient_id = p_patient AND professional_id = p_user AND clinic_id = app_clinic_id()
                    AND ended_on IS NULL AND status NOT IN ('ALTA', 'BAJA'))
$$;

-- ¿Tengo una concesión vigente sobre esta nota? Recibe los datos de la nota
-- para no tener que leer clinical_notes (evita recursión de RLS).
CREATE FUNCTION app_share_for_note(p_note uuid, p_patient uuid, p_author uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.id FROM note_shares s
   WHERE s.clinic_id = app_clinic_id() AND s.grantee_id = app_user_id()
     AND s.patient_id = p_patient AND s.author_id = p_author
     AND s.status = 'APROBADA' AND s.valid_until > now()
     AND (s.scope = 'TODAS' OR p_note = ANY (s.note_ids))
     AND app_can_read_patient(p_patient)
   ORDER BY s.valid_until DESC LIMIT 1
$$;

CREATE FUNCTION app_can_read_note(p_note uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM clinical_notes n
     WHERE n.id = p_note AND n.clinic_id = app_clinic_id()
       AND (n.author_id = app_user_id()
            OR (n.status = 'FIRMADA' AND (app_is('DIRECCION')
                                          OR app_share_for_note(n.id, n.patient_id, n.author_id) IS NOT NULL))))
$$;

-- Adenda: solo el autor de una nota firmada, y solo mientras atiende al paciente (D11).
CREATE FUNCTION app_can_amend_note(p_note uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM clinical_notes n
     WHERE n.id = p_note AND n.clinic_id = app_clinic_id() AND n.status = 'FIRMADA'
       AND n.author_id = app_user_id() AND app_is_care_team(n.patient_id))
$$;

-- ---------------------------------------------------------------------
-- Avisos dentro del sistema (sin contenido clínico)
-- ---------------------------------------------------------------------
CREATE TABLE notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  kind        text NOT NULL,
  title       text NOT NULL CHECK (length(title) <= 200),
  body        text CHECK (length(body) <= 1000),
  link        text CHECK (link ~ '^/'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);
CREATE INDEX ON notifications (user_id, created_at DESC);
CREATE INDEX ON notifications (user_id) WHERE read_at IS NULL;

-- Un aviso solo puede marcarse como leído.
CREATE FUNCTION enforce_notification_read_only() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF (to_jsonb(NEW) - 'read_at') IS DISTINCT FROM (to_jsonb(OLD) - 'read_at') THEN
    RAISE EXCEPTION 'Solo se puede marcar el aviso como leído' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notifications_read_only BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION enforce_notification_read_only();

-- ---------------------------------------------------------------------
-- Auditoría automática (solo nombres de columnas; el contenido va cifrado)
-- ---------------------------------------------------------------------
CREATE TRIGGER audit_clinical_summaries AFTER INSERT OR UPDATE OR DELETE ON clinical_summaries
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_diagnoses AFTER INSERT OR UPDATE OR DELETE ON diagnoses
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_clinical_notes AFTER INSERT OR UPDATE OR DELETE ON clinical_notes
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_note_addenda AFTER INSERT ON note_addenda
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_note_shares AFTER INSERT OR UPDATE ON note_shares
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
ALTER TABLE clinical_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE diagnoses          ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_notes     ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_addenda       ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_shares        ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications      ENABLE ROW LEVEL SECURITY;

-- Capa compartida: lee el equipo (actual o anterior) y Dirección; escribe el equipo actual y Dirección.
CREATE POLICY summaries_read ON clinical_summaries FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY summaries_write ON clinical_summaries FOR ALL
  USING (clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_is_care_team(patient_id)))
  WITH CHECK (clinic_id = app_clinic_id() AND updated_by = app_user_id()
              AND (app_is('DIRECCION') OR app_is_care_team(patient_id)));

CREATE POLICY diagnoses_read ON diagnoses FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY diagnoses_write ON diagnoses FOR ALL
  USING (clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_is_care_team(patient_id)))
  WITH CHECK (clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_is_care_team(patient_id)));

-- Notas: el autor (también tras el alta, en lectura), Dirección (firmadas) y concesiones vigentes.
CREATE POLICY notes_read ON clinical_notes FOR SELECT USING (
  clinic_id = app_clinic_id() AND (
    author_id = app_user_id()
    OR (status = 'FIRMADA' AND (app_is('DIRECCION') OR app_share_for_note(id, patient_id, author_id) IS NOT NULL))));
CREATE POLICY notes_insert ON clinical_notes FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND author_id = app_user_id() AND status = 'BORRADOR'
  AND app_is_care_team(patient_id));
CREATE POLICY notes_update ON clinical_notes FOR UPDATE
  USING (clinic_id = app_clinic_id() AND author_id = app_user_id() AND status = 'BORRADOR' AND app_is_care_team(patient_id))
  WITH CHECK (clinic_id = app_clinic_id() AND author_id = app_user_id());
CREATE POLICY notes_delete ON clinical_notes FOR DELETE
  USING (clinic_id = app_clinic_id() AND author_id = app_user_id() AND status = 'BORRADOR');

CREATE POLICY addenda_read ON note_addenda FOR SELECT USING (
  clinic_id = app_clinic_id() AND app_can_read_note(note_id));
CREATE POLICY addenda_insert ON note_addenda FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND author_id = app_user_id() AND app_can_amend_note(note_id));

CREATE POLICY shares_read ON note_shares FOR SELECT USING (
  clinic_id = app_clinic_id() AND (
    app_is('DIRECCION') OR author_id = app_user_id() OR grantee_id = app_user_id()));
CREATE POLICY shares_insert ON note_shares FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND requested_by = app_user_id() AND app_is_care_team(patient_id)
  AND app_user_in_care_team(grantee_id, patient_id) AND (
       (status = 'SOLICITADA' AND grantee_id = app_user_id())
    OR (status = 'PROPUESTA'  AND author_id  = app_user_id())));
CREATE POLICY shares_update ON note_shares FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR author_id = app_user_id()))
  WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY notifications_read ON notifications FOR SELECT USING (
  clinic_id = app_clinic_id() AND user_id = app_user_id());
CREATE POLICY notifications_insert ON notifications FOR INSERT WITH CHECK (clinic_id = app_clinic_id());
CREATE POLICY notifications_update ON notifications FOR UPDATE
  USING (clinic_id = app_clinic_id() AND user_id = app_user_id());

GRANT SELECT, INSERT, UPDATE ON clinical_summaries, diagnoses, note_shares, notifications TO clinica_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON clinical_notes TO clinica_app;
GRANT SELECT, INSERT ON note_addenda TO clinica_app;
