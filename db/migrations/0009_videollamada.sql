-- Fase 5b: videollamada (Jitsi propio con JWT).
-- Cada cita en línea tiene una sala con nombre aleatorio. El paciente entra con un enlace
-- de invitado cuyo código solo se guarda como hash; regenerarlo invalida el anterior.

ALTER TABLE appointments ADD COLUMN video_guest_hash text;
CREATE UNIQUE INDEX appointments_video_room ON appointments (video_room) WHERE video_room IS NOT NULL;
CREATE UNIQUE INDEX appointments_video_guest ON appointments (video_guest_hash) WHERE video_guest_hash IS NOT NULL;

-- Lo mínimo para que el paciente (sin sesión) entre a su sala: nada clínico.
CREATE FUNCTION public_video_guest(p_hash text)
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
   WHERE a.video_guest_hash = p_hash AND a.video_room IS NOT NULL
$$;
GRANT EXECUTE ON FUNCTION public_video_guest(text) TO clinica_app;
