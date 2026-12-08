-- =====================================================================
-- 0002 · Pacientes, tutores, status, catálogos, agenda y recordatorios
-- =====================================================================

CREATE TYPE contact_channel AS ENUM ('WHATSAPP', 'EMAIL', 'SMS', 'LLAMADA');
CREATE TYPE modality AS ENUM ('PRESENCIAL', 'EN_LINEA');
CREATE TYPE appointment_status AS ENUM ('PROGRAMADA', 'CONFIRMADA', 'ASISTIO', 'CANCELO', 'NO_ASISTIO');
CREATE TYPE block_kind AS ENUM ('DESCANSO', 'VACACIONES', 'CAPACITACION', 'PERSONAL', 'OTRO');
CREATE TYPE reminder_status AS ENUM ('PENDIENTE', 'ENVIADO', 'CONFIRMADO', 'CANCELADO_POR_PACIENTE', 'SIN_RESPUESTA', 'FALLIDO');
CREATE TYPE recipient_kind AS ENUM ('PACIENTE', 'TUTOR');

-- ---------------------------------------------------------------------
-- Pacientes: datos administrativos adicionales
-- ---------------------------------------------------------------------
ALTER TABLE patients
  ADD COLUMN sex                text CHECK (sex IN ('F', 'M', 'X')),
  ADD COLUMN gender_identity    text,
  ADD COLUMN preferred_name     text,
  ADD COLUMN curp_enc           text,          -- cifrada en la app
  ADD COLUMN curp_bidx          bytea,         -- índice ciego (HMAC) para buscar sin descifrar
  ADD COLUMN address            text,
  ADD COLUMN emergency_contact_name  text,
  ADD COLUMN emergency_contact_phone text,
  ADD COLUMN preferred_channel  contact_channel NOT NULL DEFAULT 'WHATSAPP',
  ADD COLUMN admin_notes        text;          -- SOLO notas administrativas (pagos, horarios), nunca clínicas
CREATE UNIQUE INDEX patients_curp_bidx ON patients (clinic_id, curp_bidx) WHERE curp_bidx IS NOT NULL;
CREATE INDEX patients_search ON patients USING gin (
  to_tsvector('simple', coalesce(first_name,'') || ' ' || coalesce(last_name,'') || ' ' || coalesce(second_last_name,'') || ' ' || coalesce(preferred_name,''))
);

CREATE FUNCTION patient_is_minor(p_birth date) RETURNS boolean
LANGUAGE sql STABLE AS
$$ SELECT p_birth IS NOT NULL AND p_birth > (current_date - interval '18 years')::date $$;

-- Tutores / representantes legales (menores o personas con representación).
CREATE TABLE patient_guardians (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics(id),
  patient_id         uuid NOT NULL REFERENCES patients(id),
  full_name          text NOT NULL,
  relationship       text NOT NULL,             -- madre, padre, tutor legal…
  phone              text,
  email              citext,
  is_legal_representative boolean NOT NULL DEFAULT true,
  signs_consents     boolean NOT NULL DEFAULT true,
  receives_reminders boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  archived_at        timestamptz,
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
);
CREATE INDEX ON patient_guardians (patient_id) WHERE archived_at IS NULL;

-- Historial de status: global (assignment_id NULL) o por asignación.
CREATE TABLE patient_status_history (
  id            bigserial PRIMARY KEY,
  clinic_id     uuid NOT NULL REFERENCES clinics(id),
  patient_id    uuid NOT NULL REFERENCES patients(id),
  assignment_id uuid REFERENCES care_assignments(id),
  from_status   text,
  to_status     text NOT NULL,
  reason        text NOT NULL,
  changed_by    uuid NOT NULL REFERENCES users(id),
  changed_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON patient_status_history (patient_id, changed_at DESC);

-- Los clínicos solo pueden cambiar el STATUS de sus pacientes, no los
-- datos administrativos (eso es de Recepción/Dirección). La RLS decide
-- QUÉ filas; este trigger decide QUÉ columnas.
CREATE FUNCTION enforce_clinician_patient_columns() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF app_is('DIRECCION') OR app_is('RECEPCION') OR app_user_id() IS NULL THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'global_status' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'global_status' - 'updated_at') THEN
    RAISE EXCEPTION 'Solo Recepción o Dirección modifican datos administrativos del paciente'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER patients_clinician_columns BEFORE UPDATE ON patients
  FOR EACH ROW EXECUTE FUNCTION enforce_clinician_patient_columns();

CREATE FUNCTION enforce_clinician_assignment_columns() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF app_is('DIRECCION') OR app_is('RECEPCION') OR app_user_id() IS NULL THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'ended_on' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'ended_on' - 'updated_at') THEN
    RAISE EXCEPTION 'El profesional solo puede cambiar el status de su asignación'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER assignments_clinician_columns BEFORE UPDATE ON care_assignments
  FOR EACH ROW EXECUTE FUNCTION enforce_clinician_assignment_columns();

-- ---------------------------------------------------------------------
-- Catálogos
-- ---------------------------------------------------------------------
CREATE TABLE rooms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  name        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, name)
);

CREATE TABLE service_types (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  name             text NOT NULL,                 -- "Primera vez psicología", "Seguimiento psiquiatría"
  discipline       discipline NOT NULL,
  duration_minutes int NOT NULL CHECK (duration_minutes BETWEEN 10 AND 240),
  is_first_visit   boolean NOT NULL DEFAULT false,
  price_mxn        numeric(10,2),                 -- referencia para cobros (Fase 5)
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, name)
);

-- ---------------------------------------------------------------------
-- Horarios laborales y bloqueos
-- ---------------------------------------------------------------------
CREATE TABLE work_schedules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics(id),
  professional_id uuid NOT NULL REFERENCES users(id),
  weekday         smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- ISO: 1 = lunes
  start_time      time NOT NULL,
  end_time        time NOT NULL CHECK (end_time > start_time),
  modality        modality,                                          -- NULL = ambas
  room_id         uuid REFERENCES rooms(id),
  valid_from      date NOT NULL DEFAULT current_date,
  valid_to        date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  archived_at     timestamptz
);
CREATE INDEX ON work_schedules (professional_id, weekday) WHERE archived_at IS NULL;

CREATE TABLE schedule_blocks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics(id),
  professional_id uuid NOT NULL REFERENCES users(id),
  period          tstzrange NOT NULL,
  kind            block_kind NOT NULL DEFAULT 'OTRO',
  reason          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  archived_at     timestamptz
);
CREATE INDEX ON schedule_blocks USING gist (professional_id, period) WHERE archived_at IS NULL;

-- ---------------------------------------------------------------------
-- Citas
-- ---------------------------------------------------------------------
CREATE TABLE appointments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  professional_id  uuid NOT NULL REFERENCES users(id),
  service_type_id  uuid NOT NULL REFERENCES service_types(id),
  room_id          uuid REFERENCES rooms(id),
  period           tstzrange NOT NULL CHECK (NOT isempty(period) AND lower_inc(period) AND NOT upper_inc(period)),
  modality         modality NOT NULL,
  status           appointment_status NOT NULL DEFAULT 'PROGRAMADA',
  video_room       text,                         -- sala de Jitsi (Fase 5)
  admin_notes      text,
  cancel_reason    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (modality = 'EN_LINEA' OR room_id IS NOT NULL),
  -- Las citas vigentes no se empalman por profesional, por consultorio ni por paciente.
  CONSTRAINT appointments_no_overlap_professional EXCLUDE USING gist (
    professional_id WITH =, period WITH &&) WHERE (status IN ('PROGRAMADA', 'CONFIRMADA', 'ASISTIO')),
  CONSTRAINT appointments_no_overlap_room EXCLUDE USING gist (
    room_id WITH =, period WITH &&) WHERE (status IN ('PROGRAMADA', 'CONFIRMADA', 'ASISTIO') AND room_id IS NOT NULL),
  CONSTRAINT appointments_no_overlap_patient EXCLUDE USING gist (
    patient_id WITH =, period WITH &&) WHERE (status IN ('PROGRAMADA', 'CONFIRMADA', 'ASISTIO'))
);
CREATE INDEX ON appointments USING gist (clinic_id, period);
CREATE INDEX ON appointments (patient_id, period);

CREATE TABLE appointment_status_history (
  id             bigserial PRIMARY KEY,
  clinic_id      uuid NOT NULL REFERENCES clinics(id),
  appointment_id uuid NOT NULL REFERENCES appointments(id),
  from_status    appointment_status,
  to_status      appointment_status NOT NULL,
  reason         text,
  changed_by     uuid NOT NULL REFERENCES users(id),
  changed_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON appointment_status_history (appointment_id);

-- ---------------------------------------------------------------------
-- Recordatorios
-- ---------------------------------------------------------------------
CREATE TABLE message_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  code        text NOT NULL,                  -- RECORDATORIO_CITA, ...
  channel     contact_channel NOT NULL,
  body        text NOT NULL,                  -- con variables {{paciente}}, {{fecha}}, …
  active      boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, code, channel)
);

CREATE TABLE reminders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  appointment_id   uuid NOT NULL REFERENCES appointments(id),
  channel          contact_channel NOT NULL,
  recipient_kind   recipient_kind NOT NULL,
  guardian_id      uuid REFERENCES patient_guardians(id),
  recipient_name   text NOT NULL,
  recipient_contact text NOT NULL,             -- teléfono o correo al momento del envío
  message          text NOT NULL,              -- solo datos administrativos de la cita
  is_manual        boolean NOT NULL DEFAULT true,
  status           reminder_status NOT NULL DEFAULT 'PENDIENTE',
  sent_at          timestamptz,
  responded_at     timestamptz,
  response_note    text,
  provider_message_id text,                    -- para la API de WhatsApp (Fase 5)
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON reminders (appointment_id);

-- Plantilla de recordatorio por defecto para las clínicas existentes.
CREATE FUNCTION default_message_templates(p_clinic uuid) RETURNS void LANGUAGE sql AS
$$
  INSERT INTO message_templates (clinic_id, code, channel, body) VALUES
  (p_clinic, 'RECORDATORIO_CITA', 'WHATSAPP',
   'Hola {{destinatario}}, te recordamos la cita de {{paciente}} con {{profesional}} el {{fecha}} a las {{hora}} ({{modalidad}}) en {{clinica}}. ¿Nos confirmas tu asistencia respondiendo SÍ o NO? Gracias.'),
  (p_clinic, 'RECORDATORIO_CITA', 'EMAIL',
   E'Hola {{destinatario}}:\n\nTe recordamos la cita de {{paciente}} con {{profesional}} el {{fecha}} a las {{hora}} ({{modalidad}}) en {{clinica}}.\n\nPor favor confirma tu asistencia respondiendo este correo.\n\nGracias.')
  ON CONFLICT DO NOTHING
$$;
SELECT default_message_templates(id) FROM clinics;

-- Auditoría automática de escrituras en las tablas nuevas.
CREATE TRIGGER audit_patient_guardians AFTER INSERT OR UPDATE OR DELETE ON patient_guardians
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_rooms AFTER INSERT OR UPDATE OR DELETE ON rooms
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_service_types AFTER INSERT OR UPDATE OR DELETE ON service_types
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_work_schedules AFTER INSERT OR UPDATE OR DELETE ON work_schedules
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_schedule_blocks AFTER INSERT OR UPDATE OR DELETE ON schedule_blocks
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_appointments AFTER INSERT OR UPDATE OR DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_reminders AFTER INSERT OR UPDATE OR DELETE ON reminders
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_message_templates AFTER INSERT OR UPDATE OR DELETE ON message_templates
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
CREATE FUNCTION app_is_front_desk() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT app_is('DIRECCION') OR app_is('RECEPCION') $$;

ALTER TABLE patient_guardians          ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_status_history     ENABLE ROW LEVEL SECURITY;
ALTER TABLE rooms                      ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_types              ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_schedules             ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule_blocks            ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointments               ENABLE ROW LEVEL SECURITY;
ALTER TABLE appointment_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE message_templates          ENABLE ROW LEVEL SECURITY;
ALTER TABLE reminders                  ENABLE ROW LEVEL SECURITY;

-- Tutores: mismas reglas que el paciente.
CREATE POLICY guardians_read ON patient_guardians FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_is_care_team(patient_id)));
CREATE POLICY guardians_write ON patient_guardians FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk());

-- Historial de status: lo ven quienes ven al paciente; lo escribe quien
-- puede cambiar el status (la API valida el alcance exacto).
CREATE POLICY status_history_read ON patient_status_history FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_is_care_team(patient_id)));
CREATE POLICY status_history_insert ON patient_status_history FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND changed_by = app_user_id()
  AND (app_is_front_desk() OR app_is_care_team(patient_id)));

-- Catálogos: lectura para todo el personal, escritura de Dirección.
CREATE POLICY rooms_read ON rooms FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY rooms_write ON rooms FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));
CREATE POLICY service_types_read ON service_types FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY service_types_write ON service_types FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));

-- Horarios y bloqueos: todo el personal los lee (para agendar); los
-- escriben Recepción/Dirección o el propio profesional.
CREATE POLICY schedules_read ON work_schedules FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY schedules_write ON work_schedules FOR ALL
  USING (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()))
  WITH CHECK (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()));
CREATE POLICY blocks_read ON schedule_blocks FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY blocks_write ON schedule_blocks FOR ALL
  USING (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()))
  WITH CHECK (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()));

-- Citas: Recepción/Dirección todas; cada profesional SOLO las suyas.
-- Un profesional solo agenda a pacientes de su equipo tratante.
CREATE POLICY appointments_read ON appointments FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()));
CREATE POLICY appointments_insert ON appointments FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND (
    app_is_front_desk()
    OR (professional_id = app_user_id() AND app_is_care_team(patient_id))));
CREATE POLICY appointments_update ON appointments FOR UPDATE
  USING (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()))
  WITH CHECK (clinic_id = app_clinic_id() AND (app_is_front_desk() OR professional_id = app_user_id()));

CREATE FUNCTION app_can_see_appointment(p_appointment uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM appointments a
                  WHERE a.id = p_appointment AND a.clinic_id = app_clinic_id()
                    AND (app_is_front_desk() OR a.professional_id = app_user_id()))
$$;

CREATE POLICY appt_history_read ON appointment_status_history FOR SELECT USING (
  clinic_id = app_clinic_id() AND app_can_see_appointment(appointment_id));
CREATE POLICY appt_history_insert ON appointment_status_history FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND changed_by = app_user_id() AND app_can_see_appointment(appointment_id));

CREATE POLICY templates_read ON message_templates FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY templates_write ON message_templates FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));

-- Recordatorios: los gestiona Recepción/Dirección; el profesional ve los de sus citas.
CREATE POLICY reminders_read ON reminders FOR SELECT USING (
  clinic_id = app_clinic_id() AND app_can_see_appointment(appointment_id));
CREATE POLICY reminders_write ON reminders FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk());

-- ---------------------------------------------------------------------
-- Permisos del rol de la aplicación
-- ---------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON patient_guardians, rooms, service_types, work_schedules,
  schedule_blocks, appointments, message_templates, reminders TO clinica_app;
GRANT SELECT, INSERT ON patient_status_history, appointment_status_history TO clinica_app;
GRANT USAGE ON SEQUENCE patient_status_history_id_seq, appointment_status_history_id_seq TO clinica_app;
