-- Fase 5c: recordatorios automáticos por WhatsApp y correo.
-- Los envía un proceso interno de la API que actúa, por clínica, como el usuario «Sistema»
-- (sin credenciales: no puede iniciar sesión). Así no existe ningún rol que se salte RLS.

ALTER TABLE users ADD COLUMN is_system boolean NOT NULL DEFAULT false;

ALTER TABLE clinics
  ADD COLUMN auto_reminders        boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder_hours_before integer NOT NULL DEFAULT 24 CHECK (reminder_hours_before BETWEEN 2 AND 72);

ALTER TABLE reminders
  ADD COLUMN attempts            integer NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at     timestamptz,
  ADD COLUMN last_error          text CHECK (length(last_error) <= 500),
  ADD COLUMN response_token_hash text,
  ADD COLUMN response_token_enc  text,          -- cifrado en la app: hace falta para armar el enlace al reintentar
  ADD COLUMN delivered_at        timestamptz,
  ADD COLUMN read_at             timestamptz;
CREATE UNIQUE INDEX reminders_response_token ON reminders (response_token_hash) WHERE response_token_hash IS NOT NULL;
CREATE UNIQUE INDEX reminders_provider_id ON reminders (provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE INDEX reminders_queue ON reminders (next_attempt_at) WHERE status = 'PENDIENTE' AND NOT is_manual;
-- Un solo recordatorio automático por cita, destinatario y canal.
CREATE UNIQUE INDEX reminders_one_auto ON reminders (appointment_id, recipient_kind, coalesce(guardian_id, '00000000-0000-0000-0000-000000000000'::uuid), channel)
  WHERE NOT is_manual;

-- Usuario «Sistema» de cada clínica (se crea la primera vez que se pide).
CREATE FUNCTION clinic_sys_user(p_clinic uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v uuid;
BEGIN
  SELECT id INTO v FROM users WHERE clinic_id = p_clinic AND is_system;
  IF v IS NULL THEN
    INSERT INTO users (clinic_id, email, full_name, is_system)
    VALUES (p_clinic, 'sistema+' || p_clinic || '@sistema.invalid', 'Sistema (automático)', true)
    ON CONFLICT (email) DO NOTHING RETURNING id INTO v;
    IF v IS NULL THEN SELECT id INTO v FROM users WHERE clinic_id = p_clinic AND is_system; END IF;
  END IF;
  RETURN v;
END;
$$;

-- Clínicas con recordatorios automáticos y su usuario «Sistema» (para el proceso de envío).
CREATE FUNCTION worker_reminder_clinics() RETURNS TABLE (clinic_id uuid, sys_user uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT c.id, clinic_sys_user(c.id) FROM clinics c WHERE c.auto_reminders $$;

-- Lo mínimo para la página pública de confirmación: datos administrativos de la cita.
CREATE FUNCTION public_reminder(p_hash text)
RETURNS TABLE (reminder_id uuid, clinic_id uuid, appointment_id uuid, patient_id uuid, reminder_status reminder_status,
               appointment_status appointment_status, modality modality, starts_at timestamptz, clinic_name text, timezone text,
               professional_name text, room_name text, recipient_name text, sys_user uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT r.id, r.clinic_id, a.id, a.patient_id, r.status, a.status, a.modality, lower(a.period), c.name, c.timezone,
         coalesce(pp.display_name, u.full_name), rm.name, r.recipient_name, clinic_sys_user(r.clinic_id)
    FROM reminders r
    JOIN appointments a ON a.id = r.appointment_id
    JOIN clinics c ON c.id = r.clinic_id
    JOIN users u ON u.id = a.professional_id
    LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
    LEFT JOIN rooms rm ON rm.id = a.room_id
   WHERE r.response_token_hash = p_hash
$$;

-- El webhook de WhatsApp llega sin usuario ni clínica: ubica el recordatorio por el id del mensaje.
CREATE FUNCTION webhook_reminder(p_provider_id text) RETURNS TABLE (reminder_id uuid, clinic_id uuid, sys_user uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT r.id, r.clinic_id, clinic_sys_user(r.clinic_id) FROM reminders r WHERE r.provider_message_id = p_provider_id $$;

-- La página de sala del paciente también acepta el enlace del recordatorio.
CREATE OR REPLACE FUNCTION public_video_guest(p_hash text)
RETURNS TABLE (appointment_id uuid, clinic_id uuid, patient_id uuid, room text, status appointment_status, modality modality,
               starts_at timestamptz, ends_at timestamptz, clinic_name text, timezone text, patient_first_name text, professional_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.clinic_id, a.patient_id, a.video_room, a.status, a.modality, lower(a.period), upper(a.period), c.name, c.timezone,
         coalesce(p.preferred_name, p.first_name), coalesce(pp.display_name, u.full_name)
    FROM appointments a
    JOIN clinics c ON c.id = a.clinic_id
    JOIN patients p ON p.id = a.patient_id
    JOIN users u ON u.id = a.professional_id
    LEFT JOIN professional_profiles pp ON pp.user_id = a.professional_id
   WHERE a.video_room IS NOT NULL
     AND (a.video_guest_hash = p_hash
          OR a.id = (SELECT r.appointment_id FROM reminders r WHERE r.response_token_hash = p_hash))
$$;

SELECT clinic_sys_user(id) FROM clinics;

GRANT EXECUTE ON FUNCTION worker_reminder_clinics(), public_reminder(text), webhook_reminder(text) TO clinica_app;
