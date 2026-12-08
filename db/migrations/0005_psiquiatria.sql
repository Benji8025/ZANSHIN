-- =====================================================================
-- Fase 3: psiquiatría. Recetas con folio, medicamentos activos y estudios médicos.
--
--   * Recetas: las emite un psiquiatra del equipo tratante. Una vez emitidas
--     son inmutables; solo se cancelan (con motivo) y el folio se conserva.
--     Las leen los psiquiatras que atienden o atendieron al paciente y Dirección.
--   * Medicamentos activos y estudios: los ve todo el equipo tratante (D5).
--   * El PDF de una receta se genera desde la copia cifrada que se guardó al
--     emitirla, así que reimprimir produce el mismo documento.
-- =====================================================================

CREATE TYPE prescription_status AS ENUM ('EMITIDA', 'CANCELADA');
-- Clasificación de la Ley General de Salud para leyendas y control en farmacia.
-- Los estupefacientes (grupo I) no se emiten aquí: requieren recetario especial de COFEPRIS.
CREATE TYPE controlled_class   AS ENUM ('NO', 'PSICOTROPICO_II_III', 'PSICOTROPICO_IV');
CREATE TYPE medication_status  AS ENUM ('ACTIVO', 'SUSPENDIDO', 'TERMINADO');
CREATE TYPE medication_source  AS ENUM ('RECETA', 'EXTERNO');
CREATE TYPE study_status       AS ENUM ('SOLICITADO', 'CON_RESULTADO', 'CANCELADO');
CREATE TYPE study_kind         AS ENUM ('LABORATORIO', 'GABINETE', 'IMAGEN', 'OTRO');

-- ---------------------------------------------------------------------
-- Folios consecutivos por clínica, serie y año (RX-2026-00001)
-- ---------------------------------------------------------------------
CREATE TABLE folio_counters (
  clinic_id  uuid NOT NULL REFERENCES clinics(id),
  series     text NOT NULL CHECK (series ~ '^[A-Z]{2,5}$'),
  year       integer NOT NULL,
  last_value integer NOT NULL,
  PRIMARY KEY (clinic_id, series, year)
);

-- El año sale de la zona horaria de la transacción (la de la clínica).
-- Un folio usado no se reutiliza aunque la operación se cancele después.
CREATE FUNCTION next_folio(p_series text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_year integer := extract(year FROM now())::int;
  v_n integer;
BEGIN
  IF app_clinic_id() IS NULL THEN RAISE EXCEPTION 'Sin clínica en contexto' USING ERRCODE = '42501'; END IF;
  INSERT INTO folio_counters (clinic_id, series, year, last_value) VALUES (app_clinic_id(), p_series, v_year, 1)
  ON CONFLICT (clinic_id, series, year) DO UPDATE SET last_value = folio_counters.last_value + 1
  RETURNING last_value INTO v_n;
  RETURN p_series || '-' || v_year || '-' || lpad(v_n::text, 5, '0');
END;
$$;

-- ---------------------------------------------------------------------
-- Recetas
-- ---------------------------------------------------------------------
CREATE TABLE prescriptions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id           uuid NOT NULL REFERENCES clinics(id),
  patient_id          uuid NOT NULL REFERENCES patients(id),
  prescriber_id       uuid NOT NULL REFERENCES users(id),
  folio               text NOT NULL,
  status              prescription_status NOT NULL DEFAULT 'EMITIDA',
  issued_at           timestamptz NOT NULL DEFAULT now(),
  -- Todo lo que se imprime (médico, paciente, medicamentos, indicaciones), cifrado.
  snapshot_enc        text NOT NULL,
  content_hash        text NOT NULL,
  has_controlled      boolean NOT NULL DEFAULT false,
  -- Para la verificación pública con el QR: datos no sensibles.
  verification_code   text NOT NULL UNIQUE CHECK (length(verification_code) >= 20),
  prescriber_name     text NOT NULL,
  prescriber_license  text NOT NULL,
  patient_initials    text NOT NULL,
  cancelled_at        timestamptz,
  cancelled_by        uuid REFERENCES users(id),
  cancel_reason       text CHECK (length(cancel_reason) <= 500),
  UNIQUE (clinic_id, folio),
  CHECK ((status = 'CANCELADA') = (cancelled_at IS NOT NULL))
);
CREATE INDEX ON prescriptions (patient_id, issued_at DESC);

CREATE FUNCTION enforce_prescription_immutability() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una receta emitida no se borra; se cancela' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'EMITIDA' OR NEW.status <> 'CANCELADA'
     OR (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'Una receta emitida no se modifica; solo se puede cancelar' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER prescriptions_immutable BEFORE UPDATE OR DELETE ON prescriptions
  FOR EACH ROW EXECUTE FUNCTION enforce_prescription_immutability();

-- Verificación pública (QR): sin sesión, solo datos que ya están impresos y no
-- identifican al paciente. Devuelve vacío si el código no existe.
CREATE FUNCTION public_verify_prescription(p_code text)
RETURNS TABLE (folio text, issued_at timestamptz, status prescription_status, prescriber_name text,
               prescriber_license text, patient_initials text, clinic_name text, has_controlled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT p.folio, p.issued_at, p.status, p.prescriber_name, p.prescriber_license, p.patient_initials, c.name, p.has_controlled
    FROM prescriptions p JOIN clinics c ON c.id = p.clinic_id
   WHERE p.verification_code = p_code
$$;

-- ---------------------------------------------------------------------
-- Medicamentos activos (capa compartida)
-- ---------------------------------------------------------------------
CREATE TABLE patient_medications (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id            uuid NOT NULL REFERENCES clinics(id),
  patient_id           uuid NOT NULL REFERENCES patients(id),
  generic_name         text NOT NULL CHECK (length(generic_name) BETWEEN 2 AND 120),
  brand_name           text CHECK (length(brand_name) <= 120),
  presentation         text CHECK (length(presentation) <= 160),
  dose                 text CHECK (length(dose) <= 120),
  route                text CHECK (length(route) <= 60),
  frequency            text CHECK (length(frequency) <= 160),
  controlled           controlled_class NOT NULL DEFAULT 'NO',
  source               medication_source NOT NULL,
  prescription_id      uuid REFERENCES prescriptions(id),
  prescribed_by        uuid REFERENCES users(id),
  external_prescriber  text CHECK (length(external_prescriber) <= 160),
  started_on           date NOT NULL DEFAULT current_date,
  ended_on             date,
  status               medication_status NOT NULL DEFAULT 'ACTIVO',
  status_reason        text CHECK (length(status_reason) <= 500),
  created_by           uuid NOT NULL REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'ACTIVO') = (ended_on IS NULL)),
  CHECK (source = 'EXTERNO' OR prescription_id IS NOT NULL)
);
CREATE INDEX ON patient_medications (patient_id, status);

-- Un medicamento solo cambia de estado; lo demás queda como se registró.
CREATE FUNCTION enforce_medication_columns() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF (to_jsonb(NEW) - 'status' - 'status_reason' - 'ended_on' - 'updated_at')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'ended_on' - 'updated_at') THEN
    RAISE EXCEPTION 'Para cambiar dosis o frecuencia, suspende este registro y registra el nuevo esquema'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'ACTIVO' THEN
    RAISE EXCEPTION 'El medicamento ya no está activo' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER patient_medications_columns BEFORE UPDATE ON patient_medications
  FOR EACH ROW EXECUTE FUNCTION enforce_medication_columns();

-- ---------------------------------------------------------------------
-- Estudios médicos
-- ---------------------------------------------------------------------
CREATE TABLE medical_studies (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics(id),
  patient_id         uuid NOT NULL REFERENCES patients(id),
  ordered_by         uuid NOT NULL REFERENCES users(id),
  folio              text NOT NULL,
  kind               study_kind NOT NULL,
  name               text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  indication         text CHECK (length(indication) <= 1000),        -- justificación clínica, se imprime
  fasting            boolean NOT NULL DEFAULT false,
  status             study_status NOT NULL DEFAULT 'SOLICITADO',
  ordered_at         timestamptz NOT NULL DEFAULT now(),
  result_date        date,
  result_summary_enc text,                                           -- interpretación, cifrada
  result_by          uuid REFERENCES users(id),
  result_at          timestamptz,
  cancelled_at       timestamptz,
  cancel_reason      text CHECK (length(cancel_reason) <= 500),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, folio),
  CHECK ((status = 'CON_RESULTADO') = (result_at IS NOT NULL)),
  CHECK ((status = 'CANCELADO') = (cancelled_at IS NOT NULL))
);
CREATE INDEX ON medical_studies (patient_id, ordered_at DESC);

-- La solicitud no se edita: solo recibe resultado o se cancela.
CREATE FUNCTION enforce_study_transition() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_fixed text[] := ARRAY['id','clinic_id','patient_id','ordered_by','folio','kind','name','indication','fasting','ordered_at'];
BEGIN
  IF (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(NEW)) AS e(k, v) WHERE k = ANY (v_fixed))
     IS DISTINCT FROM (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(OLD)) AS e(k, v) WHERE k = ANY (v_fixed)) THEN
    RAISE EXCEPTION 'La solicitud de un estudio no se modifica; cancélala y emite otra' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'CANCELADO' OR (OLD.status = 'CON_RESULTADO' AND NEW.status <> 'CON_RESULTADO') THEN
    RAISE EXCEPTION 'Cambio de % a % no permitido', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'CANCELADO' AND app_user_id() IS DISTINCT FROM OLD.ordered_by AND NOT app_is('DIRECCION') THEN
    RAISE EXCEPTION 'Solo quien solicitó el estudio o Dirección pueden cancelarlo' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER medical_studies_transition BEFORE UPDATE ON medical_studies
  FOR EACH ROW EXECUTE FUNCTION enforce_study_transition();
CREATE TRIGGER medical_studies_no_delete BEFORE DELETE ON medical_studies
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Archivos de resultados (PDF o imagen), cifrados por la API. Solo inserción.
CREATE TABLE study_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id),
  study_id     uuid NOT NULL REFERENCES medical_studies(id),
  patient_id   uuid NOT NULL REFERENCES patients(id),
  filename     text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  mime_type    text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256       text NOT NULL,
  content_enc  bytea NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON study_files (study_id);
CREATE TRIGGER study_files_append_only BEFORE UPDATE OR DELETE ON study_files
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------
-- Auditoría automática (solo nombres de columnas)
-- ---------------------------------------------------------------------
CREATE TRIGGER audit_prescriptions AFTER INSERT OR UPDATE ON prescriptions
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_patient_medications AFTER INSERT OR UPDATE ON patient_medications
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_medical_studies AFTER INSERT OR UPDATE ON medical_studies
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_study_files AFTER INSERT ON study_files
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
ALTER TABLE folio_counters      ENABLE ROW LEVEL SECURITY;   -- solo vía next_folio()
ALTER TABLE prescriptions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_medications ENABLE ROW LEVEL SECURITY;
ALTER TABLE medical_studies     ENABLE ROW LEVEL SECURITY;
ALTER TABLE study_files         ENABLE ROW LEVEL SECURITY;

-- Recetas: psiquiatras que atienden (o atendieron) al paciente y Dirección.
CREATE POLICY prescriptions_read ON prescriptions FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR (app_is('PSIQUIATRIA') AND app_can_read_patient(patient_id))));
CREATE POLICY prescriptions_insert ON prescriptions FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND prescriber_id = app_user_id() AND app_is('PSIQUIATRIA') AND app_is_care_team(patient_id));
CREATE POLICY prescriptions_cancel ON prescriptions FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (prescriber_id = app_user_id() OR app_is('DIRECCION')))
  WITH CHECK (clinic_id = app_clinic_id() AND cancelled_by = app_user_id());

-- Medicamentos: los ve todo el equipo (D5); los registra y cambia psiquiatría del equipo actual.
CREATE POLICY medications_read ON patient_medications FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY medications_write ON patient_medications FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('PSIQUIATRIA') AND app_is_care_team(patient_id))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('PSIQUIATRIA') AND app_is_care_team(patient_id));

-- Estudios: los ve todo el equipo (D5); los solicita psiquiatría; el resultado lo registra
-- cualquier profesional del equipo actual (el paciente suele traerlo a cualquiera).
CREATE POLICY studies_read ON medical_studies FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY studies_insert ON medical_studies FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND ordered_by = app_user_id() AND app_is('PSIQUIATRIA') AND app_is_care_team(patient_id));
CREATE POLICY studies_update ON medical_studies FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (app_is_care_team(patient_id) OR app_is('DIRECCION')))
  WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY study_files_read ON study_files FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY study_files_insert ON study_files FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND uploaded_by = app_user_id() AND app_is_care_team(patient_id));

GRANT SELECT, INSERT, UPDATE ON prescriptions, patient_medications, medical_studies TO clinica_app;
GRANT SELECT, INSERT ON study_files TO clinica_app;
GRANT EXECUTE ON FUNCTION next_folio(text), public_verify_prescription(text) TO clinica_app;
