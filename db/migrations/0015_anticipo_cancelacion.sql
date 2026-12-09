-- Qué pasa con el anticipo cuando la cita no se realiza (D16):
--   * Cancela con tiempo (al menos N horas antes): el anticipo se abona a la siguiente cita del paciente.
--     Si aún no tiene otra, queda "en espera" y se liga a la próxima que se agende.
--   * Cancela tarde: se retiene como multa (cargo por lo pagado de anticipo), salvo que Recepción lo perdone
--     (canceló la clínica o causa justificada).
--   * No asiste: ya se genera el cargo de inasistencia (150 %) y el anticipo, como saldo a favor, se aplica a él.

ALTER TABLE clinics
  ADD COLUMN cancel_notice_hours integer NOT NULL DEFAULT 24 CHECK (cancel_notice_hours BETWEEN 0 AND 168);

-- Un pago sigue sin modificarse, salvo mover su anticipo de cita, y solo desde move_deposits().
CREATE OR REPLACE FUNCTION enforce_payment() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pago no se borra; se anula con motivo' USING ERRCODE = '42501'; END IF;
  IF current_setting('app.moving_deposit', true) = 'on' AND OLD.voided_at IS NULL AND NEW.voided_at IS NULL
     AND (to_jsonb(NEW) - 'appointment_id') = (to_jsonb(OLD) - 'appointment_id') THEN
    RETURN NEW;
  END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'Un pago no se modifica; solo se anula con motivo' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION move_deposits(p_from uuid[], p_to uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM set_config('app.moving_deposit', 'on', true);
  UPDATE payments SET appointment_id = p_to WHERE appointment_id = ANY (p_from) AND voided_at IS NULL;
  PERFORM set_config('app.moving_deposit', 'off', true);
END;
$$;
REVOKE ALL ON FUNCTION move_deposits(uuid[], uuid) FROM PUBLIC;

-- Citas canceladas cuyo anticipo no se retuvo: su dinero espera la siguiente cita.
CREATE FUNCTION floating_deposit_appointments(p_patient uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(array_agg(DISTINCT a.id), '{}')
    FROM appointments a JOIN payments py ON py.appointment_id = a.id AND py.voided_at IS NULL
   WHERE a.patient_id = p_patient AND a.status = 'CANCELO'
     AND NOT EXISTS (SELECT 1 FROM charges c WHERE c.appointment_id = a.id AND c.cancelled_at IS NULL)
$$;
REVOKE ALL ON FUNCTION floating_deposit_appointments(uuid) FROM PUBLIC;

CREATE FUNCTION deposit_on_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_paid numeric;
  v_hours integer;
  v_tz text;
  v_next uuid;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status <> 'CANCELO' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM payments WHERE appointment_id = NEW.id AND voided_at IS NULL;
  IF v_paid = 0 THEN RETURN NULL; END IF;
  SELECT cancel_notice_hours, timezone INTO v_hours, v_tz FROM clinics WHERE id = NEW.clinic_id;

  IF lower(NEW.period) - now() < make_interval(hours => v_hours)
     AND coalesce(current_setting('app.deposit_waive', true), '') <> 'on' THEN
    -- Aviso tardío: el anticipo se queda como multa.
    INSERT INTO charges (clinic_id, patient_id, kind, description, service_date, appointment_id, professional_id, service_type_id,
                         amount, auto, created_by)
    VALUES (NEW.clinic_id, NEW.patient_id, 'OTRO',
            'Cancelación con menos de ' || v_hours || ' h: se retiene el anticipo como multa',
            (lower(NEW.period) AT TIME ZONE v_tz)::date, NEW.id, NEW.professional_id, NEW.service_type_id,
            v_paid, true, app_user_id());
    RETURN NULL;
  END IF;

  -- Aviso con tiempo: el anticipo pasa a la siguiente cita activa del paciente, si ya la tiene.
  SELECT id INTO v_next FROM appointments
   WHERE patient_id = NEW.patient_id AND id <> NEW.id AND status IN ('PROGRAMADA', 'CONFIRMADA') AND lower(period) > now()
   ORDER BY lower(period) LIMIT 1;
  IF v_next IS NOT NULL THEN PERFORM move_deposits(ARRAY[NEW.id], v_next); END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER appointments_deposit_cancel AFTER UPDATE OF status ON appointments
  FOR EACH ROW EXECUTE FUNCTION deposit_on_cancel();

-- Al agendar, la cita nueva recibe los anticipos en espera.
CREATE FUNCTION deposit_on_new_appointment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_from uuid[];
BEGIN
  IF NEW.status NOT IN ('PROGRAMADA', 'CONFIRMADA') THEN RETURN NULL; END IF;
  v_from := floating_deposit_appointments(NEW.patient_id);
  IF cardinality(v_from) > 0 THEN PERFORM move_deposits(v_from, NEW.id); END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER appointments_deposit_new AFTER INSERT ON appointments
  FOR EACH ROW EXECUTE FUNCTION deposit_on_new_appointment();

-- appointment_deposit ahora también informa el aviso mínimo.
DROP FUNCTION appointment_deposit(uuid);
CREATE FUNCTION appointment_deposit(p_id uuid)
RETURNS TABLE (pct integer, price numeric, required numeric, paid numeric, by_package boolean, instructions text, notice_hours integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT c.deposit_pct, st.price_mxn,
         CASE WHEN k.id IS NOT NULL OR st.price_mxn IS NULL THEN 0 ELSE round(st.price_mxn * c.deposit_pct / 100.0, 2) END,
         coalesce((SELECT sum(py.amount) FROM payments py WHERE py.appointment_id = a.id AND py.voided_at IS NULL), 0),
         k.id IS NOT NULL, c.payment_instructions, c.cancel_notice_hours
    FROM appointments a
    JOIN clinics c ON c.id = a.clinic_id
    JOIN service_types st ON st.id = a.service_type_id
    LEFT JOIN LATERAL (
      SELECT pk.id FROM patient_packages pk
       WHERE pk.patient_id = a.patient_id AND pk.cancelled_at IS NULL
         AND (pk.expires_on IS NULL OR pk.expires_on >= (lower(a.period) AT TIME ZONE c.timezone)::date)
         AND (pk.service_type_id = a.service_type_id OR (pk.service_type_id IS NULL AND pk.discipline = st.discipline))
         AND pk.sessions_total > (SELECT count(*) FROM charges ch WHERE ch.covered_by_package_id = pk.id AND ch.cancelled_at IS NULL)
       LIMIT 1) k ON true
   WHERE a.id = p_id
     AND (app_user_id() IS NULL OR (a.clinic_id = app_clinic_id() AND app_is_front_desk()))
$$;
REVOKE ALL ON FUNCTION appointment_deposit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION appointment_deposit(uuid) TO clinica_app;
