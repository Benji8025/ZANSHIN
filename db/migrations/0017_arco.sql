-- Fase 6a: derechos ARCO (Acceso, Rectificación, Cancelación, Oposición) de la LFPDPPP.
--
-- * Recepción registra la solicitud; Dirección la resuelve y la hace efectiva.
-- * Plazos en días hábiles: 20 para responder y 15 para hacerla efectiva si procede (los calcula la API).
-- * Cancelación = BLOQUEO: el expediente clínico debe conservarse al menos 5 años desde el último acto
--   (NOM-004-SSA3-2012), así que no se borra: queda solo para Dirección, sin citas ni mensajes, con fecha
--   a partir de la cual podrá suprimirse.
-- * Oposición: el paciente deja de recibir mensajes automáticos (recordatorios).

CREATE TYPE arco_right AS ENUM ('ACCESO', 'RECTIFICACION', 'CANCELACION', 'OPOSICION');
CREATE TYPE arco_status AS ENUM ('RECIBIDA', 'RESPONDIDA', 'ATENDIDA');
CREATE TYPE arco_decision AS ENUM ('PROCEDENTE', 'PROCEDENTE_PARCIAL', 'IMPROCEDENTE');

ALTER TABLE patients
  ADD COLUMN no_automatic_messages boolean NOT NULL DEFAULT false,
  ADD COLUMN blocked_at   timestamptz,
  ADD COLUMN blocked_by   uuid REFERENCES users(id),
  ADD COLUMN block_reason text,
  ADD COLUMN retain_until date,
  ADD CONSTRAINT patients_blocked CHECK ((blocked_at IS NULL) = (retain_until IS NULL) AND (blocked_at IS NULL) = (block_reason IS NULL));

CREATE TABLE arco_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  folio            text NOT NULL,
  patient_id       uuid NOT NULL REFERENCES patients(id),
  right_kind       arco_right NOT NULL,
  requester_name   text NOT NULL CHECK (length(requester_name) BETWEEN 3 AND 200),
  requester_relation text NOT NULL CHECK (requester_relation IN ('TITULAR', 'TUTOR', 'REPRESENTANTE')),
  identity_document text NOT NULL CHECK (length(identity_document) BETWEEN 2 AND 200),   -- p. ej. «INE, revisada en recepción»
  channel          text NOT NULL CHECK (channel IN ('PRESENCIAL', 'CORREO', 'OTRO')),
  contact          text CHECK (length(contact) <= 200),                                     -- a dónde se envía la respuesta
  description      text NOT NULL CHECK (length(description) BETWEEN 5 AND 4000),
  received_on      date NOT NULL,
  response_due     date NOT NULL,
  status           arco_status NOT NULL DEFAULT 'RECIBIDA',
  decision         arco_decision,
  response         text CHECK (length(response) <= 4000),
  responded_at     timestamptz,
  responded_by     uuid REFERENCES users(id),
  execution_due    date,
  executed_at      timestamptz,
  executed_by      uuid REFERENCES users(id),
  execution_note   text CHECK (length(execution_note) <= 4000),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id),
  UNIQUE (clinic_id, folio),
  CHECK (response_due >= received_on),
  CONSTRAINT arco_responded CHECK ((status = 'RECIBIDA') = (decision IS NULL)
                                   AND (decision IS NULL) = (responded_at IS NULL) AND (decision IS NULL) = (response IS NULL)),
  CONSTRAINT arco_executed CHECK ((status = 'ATENDIDA') = (executed_at IS NOT NULL)),
  CONSTRAINT arco_execution_due CHECK ((decision IN ('PROCEDENTE', 'PROCEDENTE_PARCIAL')) = (execution_due IS NOT NULL))
);
CREATE INDEX ON arco_requests (clinic_id, status, response_due);
CREATE INDEX ON arco_requests (patient_id);

-- Lo recibido no cambia; la respuesta se da una vez; atender solo lo que procede.
CREATE FUNCTION enforce_arco() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una solicitud ARCO no se borra' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'decision' - 'response' - 'responded_at' - 'responded_by' - 'execution_due'
                    - 'executed_at' - 'executed_by' - 'execution_note')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'decision' - 'response' - 'responded_at' - 'responded_by' - 'execution_due'
                    - 'executed_at' - 'executed_by' - 'execution_note') THEN
    RAISE EXCEPTION 'Los datos de la solicitud no se modifican' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'ATENDIDA' THEN RAISE EXCEPTION 'La solicitud ya fue atendida' USING ERRCODE = '42501'; END IF;
  IF OLD.status = 'RESPONDIDA' AND (NEW.decision, NEW.response, NEW.responded_at, NEW.responded_by, NEW.execution_due)
                                   IS DISTINCT FROM (OLD.decision, OLD.response, OLD.responded_at, OLD.responded_by, OLD.execution_due) THEN
    RAISE EXCEPTION 'La respuesta ya se dio y no cambia' USING ERRCODE = '42501';
  END IF;
  IF NEW.status = 'ATENDIDA' AND OLD.decision = 'IMPROCEDENTE' THEN
    RAISE EXCEPTION 'Una solicitud improcedente no se hace efectiva' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER arco_rules BEFORE UPDATE OR DELETE ON arco_requests FOR EACH ROW EXECUTE FUNCTION enforce_arco();
CREATE TRIGGER audit_arco_requests AFTER INSERT OR UPDATE ON arco_requests FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- Expediente bloqueado: no cambia (salvo que Dirección registre la supresión en el futuro) y no admite citas.
CREATE FUNCTION enforce_patient_block() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF OLD.blocked_at IS NOT NULL THEN
    RAISE EXCEPTION 'El expediente está bloqueado por una solicitud de cancelación (ARCO); no se modifica' USING ERRCODE = '42501';
  END IF;
  IF NEW.blocked_at IS NOT NULL AND NOT app_is('DIRECCION') THEN
    RAISE EXCEPTION 'Solo Dirección bloquea un expediente' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER patients_block BEFORE UPDATE ON patients FOR EACH ROW EXECUTE FUNCTION enforce_patient_block();

CREATE FUNCTION enforce_appointment_unblocked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF EXISTS (SELECT 1 FROM patients WHERE id = NEW.patient_id AND blocked_at IS NOT NULL) THEN
    RAISE EXCEPTION 'El expediente del paciente está bloqueado (ARCO); no se agendan citas' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointments_unblocked BEFORE INSERT ON appointments FOR EACH ROW EXECUTE FUNCTION enforce_appointment_unblocked();

-- Un expediente bloqueado solo lo ve Dirección.
DROP POLICY patients_read ON patients;
CREATE POLICY patients_read ON patients FOR SELECT USING (
  clinic_id = app_clinic_id() AND (blocked_at IS NULL OR app_is('DIRECCION'))
  AND (app_is_front_desk() OR app_can_read_patient(id)));

ALTER TABLE arco_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY arco_read ON arco_requests FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY arco_insert ON arco_requests FOR INSERT WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk() AND created_by = app_user_id());
CREATE POLICY arco_update ON arco_requests FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id());
GRANT SELECT, INSERT, UPDATE ON arco_requests TO clinica_app;
