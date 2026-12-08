-- =====================================================================
-- Fase 4: evaluación psicológica y documentos.
--
--   * Psicometría: resultados de pruebas (calificadas por la API o capturadas),
--     visibles para todo el equipo tratante (D5). No se editan: se anulan con motivo.
--   * Informes de evaluación: borrador del autor → firmado e inmutable (como las notas),
--     visible para el equipo tratante una vez firmado.
--   * Cartas (D3): plantilla estándar; las solicita Recepción o el equipo, las aprueba
--     y firma el profesional; Recepción solo imprime o envía.
--   * Consentimientos: plantillas versionadas y firma autógrafa digitalizada.
--     Para menores firma un tutor autorizado (D6). No se borran: se revocan.
-- =====================================================================

CREATE TYPE result_status  AS ENUM ('VALIDA', 'ANULADA');
CREATE TYPE letter_kind    AS ENUM ('CONSTANCIA_ASISTENCIA', 'CONSTANCIA_TRATAMIENTO', 'CARTA_ALTA', 'OTRA');
CREATE TYPE letter_status  AS ENUM ('SOLICITADA', 'APROBADA', 'RECHAZADA', 'ENTREGADA', 'CANCELADA');
CREATE TYPE delivery_method AS ENUM ('IMPRESA', 'CORREO', 'OTRO');
CREATE TYPE consent_kind   AS ENUM ('TRATAMIENTO_PSICOLOGICO', 'TRATAMIENTO_PSIQUIATRICO', 'AVISO_PRIVACIDAD', 'TELECONSULTA', 'OTRO');
CREATE TYPE consent_status AS ENUM ('VIGENTE', 'REVOCADO');

-- ¿El usuario atiende o atendió alguna vez al paciente? (firmante de una carta de alta)
CREATE FUNCTION app_user_treated_patient(p_user uuid, p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM care_assignments
                  WHERE patient_id = p_patient AND professional_id = p_user AND clinic_id = app_clinic_id())
$$;

-- ---------------------------------------------------------------------
-- Psicometría
-- ---------------------------------------------------------------------
CREATE TABLE psychometric_results (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  administered_by  uuid NOT NULL REFERENCES users(id),
  instrument       text NOT NULL CHECK (instrument ~ '^[A-Z0-9_]{2,30}$'),   -- PHQ9, GAD7, AUDIT, OTRA
  instrument_name  text NOT NULL CHECK (length(instrument_name) BETWEEN 2 AND 160),
  administered_on  date NOT NULL,
  -- Puntaje y severidad en claro para graficar la evolución; respuestas e interpretación, cifradas.
  total_score      numeric(8,2),
  severity         text CHECK (length(severity) <= 80),
  flags            text[] NOT NULL DEFAULT '{}',          -- p. ej. {RIESGO_SUICIDA}
  data_enc         text NOT NULL,
  status           result_status NOT NULL DEFAULT 'VALIDA',
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text CHECK (length(void_reason) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'ANULADA') = (voided_at IS NOT NULL))
);
CREATE INDEX ON psychometric_results (patient_id, instrument, administered_on);

CREATE FUNCTION enforce_result_void() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un resultado no se borra; se anula con motivo' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'VALIDA' OR NEW.status <> 'ANULADA'
     OR (to_jsonb(NEW) - 'status' - 'voided_at' - 'voided_by' - 'void_reason')
        IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'Un resultado no se modifica; solo se puede anular' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER psychometric_results_void BEFORE UPDATE OR DELETE ON psychometric_results
  FOR EACH ROW EXECUTE FUNCTION enforce_result_void();

CREATE TABLE psychometric_files (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id),
  result_id    uuid NOT NULL REFERENCES psychometric_results(id),
  patient_id   uuid NOT NULL REFERENCES patients(id),
  filename     text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  mime_type    text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes   integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256       text NOT NULL,
  content_enc  bytea NOT NULL,
  uploaded_by  uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON psychometric_files (result_id);
CREATE TRIGGER psychometric_files_append_only BEFORE UPDATE OR DELETE ON psychometric_files
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------
-- Informes de evaluación psicológica
-- ---------------------------------------------------------------------
CREATE TABLE evaluation_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics(id),
  patient_id    uuid NOT NULL REFERENCES patients(id),
  author_id     uuid NOT NULL REFERENCES users(id),
  title         text NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
  status        note_status NOT NULL DEFAULT 'BORRADOR',
  content_enc   text NOT NULL,
  result_ids    uuid[] NOT NULL DEFAULT '{}',     -- pruebas que respaldan el informe
  folio         text,
  content_hash  text,
  signed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, folio),
  CHECK ((status = 'FIRMADA') = (signed_at IS NOT NULL AND content_hash IS NOT NULL AND folio IS NOT NULL))
);
CREATE INDEX ON evaluation_reports (patient_id, created_at DESC);

CREATE FUNCTION enforce_report_immutability() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'FIRMADA' THEN
      RAISE EXCEPTION 'Un informe firmado no se puede borrar' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'FIRMADA' THEN
    RAISE EXCEPTION 'Un informe firmado no se puede modificar' USING ERRCODE = '42501';
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.author_id <> OLD.author_id OR NEW.clinic_id <> OLD.clinic_id THEN
    RAISE EXCEPTION 'No se puede cambiar el paciente ni el autor de un informe' USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER evaluation_reports_immutable BEFORE UPDATE OR DELETE ON evaluation_reports
  FOR EACH ROW EXECUTE FUNCTION enforce_report_immutability();

-- ---------------------------------------------------------------------
-- Cartas (D3)
--   SOLICITADA → APROBADA (firma el profesional) | RECHAZADA (el profesional, con motivo)
--              | CANCELADA (quien la pidió o Dirección)
--   APROBADA   → ENTREGADA (Recepción o Dirección) | CANCELADA (firmante o Dirección)
--   ENTREGADA  → CANCELADA (firmante o Dirección: la verificación pública lo mostrará)
-- ---------------------------------------------------------------------
CREATE TABLE letter_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  kind        letter_kind NOT NULL,
  title       text NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
  body        text NOT NULL CHECK (length(body) BETWEEN 10 AND 8000),
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, kind)
);

CREATE TABLE letters (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics(id),
  patient_id         uuid NOT NULL REFERENCES patients(id),
  kind               letter_kind NOT NULL,
  title              text NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
  signer_id          uuid NOT NULL REFERENCES users(id),
  requested_by       uuid NOT NULL REFERENCES users(id),
  requested_at       timestamptz NOT NULL DEFAULT now(),
  addressee          text NOT NULL DEFAULT 'A quien corresponda' CHECK (length(addressee) BETWEEN 3 AND 200),
  body_enc           text NOT NULL,
  status             letter_status NOT NULL DEFAULT 'SOLICITADA',
  folio              text,
  approved_at        timestamptz,
  content_hash       text,
  verification_code  text UNIQUE CHECK (length(verification_code) >= 20),
  signer_name        text,
  signer_license     text,
  patient_initials   text,
  decision_reason    text CHECK (length(decision_reason) <= 500),
  delivered_at       timestamptz,
  delivered_by       uuid REFERENCES users(id),
  delivery_method    delivery_method,
  delivered_to       text CHECK (length(delivered_to) <= 200),
  cancelled_at       timestamptz,
  cancelled_by       uuid REFERENCES users(id),
  cancel_reason      text CHECK (length(cancel_reason) <= 500),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, folio),
  CHECK ((approved_at IS NOT NULL) = (folio IS NOT NULL AND content_hash IS NOT NULL AND verification_code IS NOT NULL)),
  CHECK (status NOT IN ('APROBADA', 'ENTREGADA') OR approved_at IS NOT NULL),
  CHECK (status <> 'ENTREGADA' OR delivered_at IS NOT NULL),   -- una entregada puede cancelarse después
  CHECK ((status = 'CANCELADA') = (cancelled_at IS NOT NULL))
);
CREATE INDEX ON letters (clinic_id, status, requested_at DESC);
CREATE INDEX ON letters (patient_id);

CREATE FUNCTION enforce_letter_transition() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_me uuid := app_user_id();
  v_fixed text[] := ARRAY['id','clinic_id','patient_id','kind','signer_id','requested_by','requested_at'];
  v_after_approval text[] := ARRAY['status','delivered_at','delivered_by','delivery_method','delivered_to',
                                   'cancelled_at','cancelled_by','cancel_reason','updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una carta no se borra; se cancela' USING ERRCODE = '42501';
  END IF;
  IF (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(NEW)) e(k, v) WHERE k = ANY (v_fixed))
     IS DISTINCT FROM (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(OLD)) e(k, v) WHERE k = ANY (v_fixed)) THEN
    RAISE EXCEPTION 'No se puede cambiar el paciente, el tipo ni el firmante de una carta' USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'SOLICITADA' THEN
    IF NEW.status = 'SOLICITADA' THEN
      IF v_me IS DISTINCT FROM OLD.requested_by AND v_me IS DISTINCT FROM OLD.signer_id THEN
        RAISE EXCEPTION 'Solo quien la solicitó o el firmante editan la carta' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'APROBADA' THEN
      IF v_me IS DISTINCT FROM OLD.signer_id THEN
        RAISE EXCEPTION 'Solo el profesional firmante aprueba la carta' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'RECHAZADA' THEN
      IF v_me IS DISTINCT FROM OLD.signer_id OR NEW.decision_reason IS NULL THEN
        RAISE EXCEPTION 'Solo el profesional firmante rechaza la carta, con motivo' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'CANCELADA' THEN
      IF v_me IS DISTINCT FROM OLD.requested_by AND NOT app_is('DIRECCION') THEN
        RAISE EXCEPTION 'Solo quien la solicitó o Dirección la cancelan' USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Cambio de % a % no permitido', OLD.status, NEW.status USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status IN ('APROBADA', 'ENTREGADA') THEN
    IF (to_jsonb(NEW) - v_after_approval) IS DISTINCT FROM (to_jsonb(OLD) - v_after_approval) THEN
      RAISE EXCEPTION 'Una carta aprobada no se modifica; si hay un error, se cancela y se solicita otra' USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'ENTREGADA' AND OLD.status = 'APROBADA' THEN
      IF NOT app_is_front_desk() THEN
        RAISE EXCEPTION 'La entrega la registra Recepción' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'CANCELADA' THEN
      IF v_me IS DISTINCT FROM OLD.signer_id AND NOT app_is('DIRECCION') THEN
        RAISE EXCEPTION 'Solo el firmante o Dirección cancelan una carta aprobada' USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Cambio de % a % no permitido', OLD.status, NEW.status USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'La carta está % y ya no cambia', lower(OLD.status::text) USING ERRCODE = '42501';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER letters_transition BEFORE UPDATE OR DELETE ON letters
  FOR EACH ROW EXECUTE FUNCTION enforce_letter_transition();

CREATE FUNCTION public_verify_letter(p_code text)
RETURNS TABLE (folio text, title text, approved_at timestamptz, status letter_status, signer_name text,
               signer_license text, patient_initials text, clinic_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT l.folio, l.title, l.approved_at, l.status, l.signer_name, l.signer_license, l.patient_initials, c.name
    FROM letters l JOIN clinics c ON c.id = l.clinic_id
   WHERE l.verification_code = p_code AND l.approved_at IS NOT NULL
$$;

-- ---------------------------------------------------------------------
-- Consentimientos
-- ---------------------------------------------------------------------
CREATE TABLE consent_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  kind        consent_kind NOT NULL,
  version     integer NOT NULL CHECK (version >= 1),
  title       text NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
  body        text NOT NULL CHECK (length(body) BETWEEN 20 AND 20000),
  active      boolean NOT NULL DEFAULT true,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, kind, version)
);
-- Una versión ya firmada por alguien no puede cambiar de texto: solo se desactiva.
CREATE UNIQUE INDEX consent_templates_one_active ON consent_templates (clinic_id, kind) WHERE active;
CREATE FUNCTION enforce_consent_template() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'active') IS DISTINCT FROM (to_jsonb(OLD) - 'active') THEN
    RAISE EXCEPTION 'El texto de un consentimiento no se modifica; crea una versión nueva' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER consent_templates_versioned BEFORE UPDATE OR DELETE ON consent_templates
  FOR EACH ROW EXECUTE FUNCTION enforce_consent_template();

CREATE TABLE consents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinics(id),
  patient_id        uuid NOT NULL REFERENCES patients(id),
  template_id       uuid NOT NULL REFERENCES consent_templates(id),
  kind              consent_kind NOT NULL,
  title             text NOT NULL,
  body              text NOT NULL,                 -- texto exacto que se firmó (ya con nombres)
  signer_kind       recipient_kind NOT NULL,       -- PACIENTE o TUTOR
  guardian_id       uuid REFERENCES patient_guardians(id),
  signer_name       text NOT NULL CHECK (length(signer_name) BETWEEN 3 AND 200),
  signature_enc     bytea NOT NULL,                -- PNG de la firma, cifrado
  signature_sha256  text NOT NULL,
  document_hash     text NOT NULL,
  signed_at         timestamptz NOT NULL DEFAULT now(),
  collected_by      uuid NOT NULL REFERENCES users(id),
  status            consent_status NOT NULL DEFAULT 'VIGENTE',
  revoked_at        timestamptz,
  revoked_by        uuid REFERENCES users(id),
  revoke_reason     text CHECK (length(revoke_reason) <= 500),
  CHECK ((signer_kind = 'TUTOR') = (guardian_id IS NOT NULL)),
  CHECK ((status = 'REVOCADO') = (revoked_at IS NOT NULL))
);
CREATE INDEX ON consents (patient_id, kind, signed_at DESC);

-- D6: un menor no firma por sí mismo; firma un tutor de ese paciente autorizado para firmar.
CREATE FUNCTION enforce_consent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_birth date;
  v_tpl consent_templates;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un consentimiento no se borra; se revoca' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'VIGENTE' OR NEW.status <> 'REVOCADO'
       OR (to_jsonb(NEW) - 'status' - 'revoked_at' - 'revoked_by' - 'revoke_reason')
          IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'revoked_at' - 'revoked_by' - 'revoke_reason') THEN
      RAISE EXCEPTION 'Un consentimiento firmado no se modifica; solo se puede revocar' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO v_tpl FROM consent_templates WHERE id = NEW.template_id AND clinic_id = NEW.clinic_id;
  IF v_tpl.id IS NULL OR NOT v_tpl.active OR v_tpl.kind <> NEW.kind THEN
    RAISE EXCEPTION 'La plantilla de consentimiento no está vigente' USING ERRCODE = '42501';
  END IF;
  SELECT birth_date INTO v_birth FROM patients WHERE id = NEW.patient_id AND clinic_id = NEW.clinic_id;
  IF v_birth IS NOT NULL AND v_birth > NEW.signed_at::date - interval '18 years'   -- fecha en la zona de la clínica (TimeZone de la transacción)
     AND NEW.signer_kind = 'PACIENTE' THEN
    RAISE EXCEPTION 'El paciente es menor de edad: firma su tutor' USING ERRCODE = '42501';
  END IF;
  IF NEW.signer_kind = 'TUTOR' AND NOT EXISTS (
       SELECT 1 FROM patient_guardians g WHERE g.id = NEW.guardian_id AND g.patient_id = NEW.patient_id
          AND g.signs_consents AND g.archived_at IS NULL) THEN
    RAISE EXCEPTION 'Ese tutor no está autorizado para firmar consentimientos de este paciente' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER consents_rules BEFORE INSERT OR UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION enforce_consent();

-- ---------------------------------------------------------------------
-- Plantillas por defecto (modelos: la clínica debe revisarlas con su asesor legal)
-- ---------------------------------------------------------------------
CREATE FUNCTION default_document_templates(p_clinic uuid) RETURNS void LANGUAGE sql AS
$$
  INSERT INTO letter_templates (clinic_id, kind, title, body) VALUES
  (p_clinic, 'CONSTANCIA_ASISTENCIA', 'Constancia de asistencia',
   E'Por medio de la presente se hace constar que {{paciente}} acude a {{clinica}} para recibir atención {{tipo_atencion}} con {{profesional}} desde el {{fecha_inicio}}.\n\nA la fecha ha asistido a {{sesiones}} sesiones; la más reciente fue el {{ultima_sesion}}.\n\nSe extiende la presente a petición de la persona interesada, para los fines que a ella convengan.'),
  (p_clinic, 'CONSTANCIA_TRATAMIENTO', 'Constancia de tratamiento',
   E'Por medio de la presente se hace constar que {{paciente}} se encuentra en tratamiento {{tipo_atencion}} en {{clinica}}, a cargo de {{profesional}}, desde el {{fecha_inicio}}.\n\nSe recomienda brindarle las facilidades necesarias para continuar asistiendo a sus sesiones.\n\nSe extiende la presente a petición de la persona interesada, para los fines que a ella convengan.'),
  (p_clinic, 'CARTA_ALTA', 'Carta de alta',
   E'Por medio de la presente se hace constar que {{paciente}} recibió atención {{tipo_atencion}} en {{clinica}}, a cargo de {{profesional}}, del {{fecha_inicio}} al {{fecha_alta}}, con un total de {{sesiones}} sesiones.\n\nA la fecha concluyó su proceso y fue dado(a) de alta.\n\nSe extiende la presente a petición de la persona interesada, para los fines que a ella convengan.'),
  (p_clinic, 'OTRA', 'Carta',
   E'Escribe aquí el contenido de la carta.')
  ON CONFLICT DO NOTHING;

  INSERT INTO consent_templates (clinic_id, kind, version, title, body) VALUES
  (p_clinic, 'TRATAMIENTO_PSICOLOGICO', 1, 'Consentimiento informado para atención psicológica',
   E'Yo, {{firmante}}, {{en_calidad}}, declaro que en {{clinica}} se me explicó de forma clara y suficiente:\n\n1. En qué consiste la atención psicológica (evaluación y psicoterapia), sus objetivos, beneficios esperados, alcances y posibles molestias, así como las alternativas disponibles.\n2. Que la información que comparta es confidencial y se resguarda en un expediente clínico conforme a la NOM-004-SSA3-2012. La confidencialidad tiene límites: riesgo para la vida o integridad de la persona atendida o de terceros, sospecha de maltrato a menores o personas vulnerables, y requerimientos de autoridad competente.\n3. Que el expediente puede ser consultado por el equipo tratante de la clínica y por la Dirección para fines de supervisión y calidad.\n4. Las condiciones de las sesiones: duración, frecuencia, honorarios y política de cancelación.\n5. Que puedo hacer preguntas en cualquier momento y retirar este consentimiento cuando lo decida, sin que ello afecte la atención que corresponda.\n\nHabiendo comprendido lo anterior, otorgo mi consentimiento para que {{paciente}} reciba atención psicológica.'),
  (p_clinic, 'TRATAMIENTO_PSIQUIATRICO', 1, 'Consentimiento informado para atención psiquiátrica',
   E'Yo, {{firmante}}, {{en_calidad}}, declaro que en {{clinica}} se me explicó de forma clara y suficiente:\n\n1. En qué consiste la valoración y el tratamiento psiquiátrico, incluyendo, en su caso, el uso de medicamentos, sus beneficios esperados, efectos adversos frecuentes y las precauciones necesarias.\n2. Que puedo requerir estudios de laboratorio o gabinete para un tratamiento seguro.\n3. Que no debo suspender ni modificar la medicación sin indicación médica, y que debo informar cualquier efecto adverso, embarazo o uso de otras sustancias.\n4. Que la información es confidencial, con los límites que marca la ley, y se resguarda conforme a la NOM-004-SSA3-2012.\n5. Que la clínica no surte medicamentos: las recetas se surten en farmacias externas.\n6. Que puedo retirar este consentimiento cuando lo decida.\n\nHabiendo comprendido lo anterior, otorgo mi consentimiento para que {{paciente}} reciba atención psiquiátrica.'),
  (p_clinic, 'AVISO_PRIVACIDAD', 1, 'Aviso de privacidad integral',
   E'{{razon_social}} ({{clinica}}), con domicilio en {{domicilio}}, es responsable del tratamiento de los datos personales de {{paciente}}, incluidos datos sensibles de salud, conforme a la Ley Federal de Protección de Datos Personales en Posesión de los Particulares.\n\nFinalidades: brindar atención en salud mental, integrar y resguardar el expediente clínico, agendar citas y enviar recordatorios, cobrar y facturar los servicios. No se usan con fines publicitarios.\n\nTransferencias: solo las que exige la ley o la autoridad competente.\n\nDerechos ARCO: puede solicitar el acceso, rectificación, cancelación u oposición, así como revocar su consentimiento, en el domicilio de la clínica o por los medios de contacto publicados.\n\nYo, {{firmante}}, {{en_calidad}}, manifiesto que leí este aviso y otorgo mi consentimiento expreso para el tratamiento de los datos personales sensibles descritos.'),
  (p_clinic, 'TELECONSULTA', 1, 'Consentimiento para atención en línea',
   E'Yo, {{firmante}}, {{en_calidad}}, acepto que {{paciente}} reciba atención por videollamada en {{clinica}}.\n\nSe me explicó que: la sesión no se graba; debo conectarme desde un lugar privado; la conexión puede fallar y en ese caso se acordará cómo continuar; en una emergencia debo acudir a urgencias o llamar al 911; y que puedo pedir volver a la atención presencial cuando lo desee.'),
  (p_clinic, 'OTRO', 1, 'Consentimiento',
   E'Yo, {{firmante}}, {{en_calidad}}, otorgo mi consentimiento en {{clinica}} para lo siguiente respecto de {{paciente}}:\n\n(Describir.)')
  ON CONFLICT DO NOTHING;
$$;
SELECT default_document_templates(id) FROM clinics;

-- ---------------------------------------------------------------------
-- Auditoría automática (solo nombres de columnas)
-- ---------------------------------------------------------------------
CREATE TRIGGER audit_psychometric_results AFTER INSERT OR UPDATE ON psychometric_results FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_psychometric_files AFTER INSERT ON psychometric_files FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_evaluation_reports AFTER INSERT OR UPDATE OR DELETE ON evaluation_reports FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_letter_templates AFTER INSERT OR UPDATE ON letter_templates FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_letters AFTER INSERT OR UPDATE ON letters FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_consent_templates AFTER INSERT OR UPDATE ON consent_templates FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_consents AFTER INSERT OR UPDATE ON consents FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
ALTER TABLE psychometric_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE psychometric_files   ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_reports   ENABLE ROW LEVEL SECURITY;
ALTER TABLE letter_templates     ENABLE ROW LEVEL SECURITY;
ALTER TABLE letters              ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_templates    ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents             ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app_is_clinician() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_is('PSICOLOGIA') OR app_is('PSIQUIATRIA') $$;

-- Pruebas: todo el equipo tratante (D5) y Dirección; las aplica un clínico del equipo actual.
CREATE POLICY results_read ON psychometric_results FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY results_insert ON psychometric_results FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND administered_by = app_user_id() AND app_is_clinician() AND app_is_care_team(patient_id));
CREATE POLICY results_void ON psychometric_results FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (administered_by = app_user_id() OR app_is('DIRECCION')))
  WITH CHECK (clinic_id = app_clinic_id() AND voided_by = app_user_id());

CREATE POLICY pfiles_read ON psychometric_files FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)));
CREATE POLICY pfiles_insert ON psychometric_files FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND uploaded_by = app_user_id() AND app_is_care_team(patient_id));

-- Informes: borrador solo del autor; firmado, del equipo tratante y Dirección.
CREATE POLICY reports_read ON evaluation_reports FOR SELECT USING (
  clinic_id = app_clinic_id() AND (author_id = app_user_id()
    OR (status = 'FIRMADA' AND (app_is('DIRECCION') OR app_can_read_patient(patient_id)))));
CREATE POLICY reports_insert ON evaluation_reports FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND author_id = app_user_id() AND status = 'BORRADOR'
  AND app_is_clinician() AND app_is_care_team(patient_id));
CREATE POLICY reports_update ON evaluation_reports FOR UPDATE
  USING (clinic_id = app_clinic_id() AND author_id = app_user_id() AND app_is_care_team(patient_id))
  WITH CHECK (clinic_id = app_clinic_id() AND author_id = app_user_id());
CREATE POLICY reports_delete ON evaluation_reports FOR DELETE
  USING (clinic_id = app_clinic_id() AND author_id = app_user_id() AND status = 'BORRADOR');

-- Plantillas: las lee todo el personal; las cambia Dirección.
CREATE POLICY letter_templates_read ON letter_templates FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY letter_templates_write ON letter_templates FOR UPDATE
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION')) WITH CHECK (clinic_id = app_clinic_id());
CREATE POLICY consent_templates_read ON consent_templates FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY consent_templates_insert ON consent_templates FOR INSERT
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));
CREATE POLICY consent_templates_update ON consent_templates FOR UPDATE
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION')) WITH CHECK (clinic_id = app_clinic_id());

-- Cartas: Recepción y Dirección (las tramitan), quien la pidió y el firmante.
-- El resto del equipo tratante no las ve: pueden llevar información que el paciente pidió para un tercero.
CREATE POLICY letters_read ON letters FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR signer_id = app_user_id() OR requested_by = app_user_id()));
CREATE POLICY letters_insert ON letters FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND requested_by = app_user_id() AND status = 'SOLICITADA' AND approved_at IS NULL
  AND (app_is_front_desk() OR app_can_read_patient(patient_id))
  AND app_user_treated_patient(signer_id, patient_id));
CREATE POLICY letters_update ON letters FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (app_is_front_desk() OR signer_id = app_user_id() OR requested_by = app_user_id()))
  WITH CHECK (clinic_id = app_clinic_id());

-- Consentimientos: los ven Recepción, Dirección y el equipo tratante (actual o anterior).
CREATE POLICY consents_read ON consents FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_can_read_patient(patient_id)));
CREATE POLICY consents_insert ON consents FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND collected_by = app_user_id() AND (app_is_front_desk() OR app_is_care_team(patient_id)));
CREATE POLICY consents_revoke ON consents FOR UPDATE
  USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND revoked_by = app_user_id());

GRANT SELECT, INSERT, UPDATE ON psychometric_results, letters, consents, consent_templates TO clinica_app;
GRANT SELECT, INSERT ON psychometric_files TO clinica_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON evaluation_reports TO clinica_app;
GRANT SELECT, UPDATE ON letter_templates TO clinica_app;
GRANT EXECUTE ON FUNCTION public_verify_letter(text) TO clinica_app;
