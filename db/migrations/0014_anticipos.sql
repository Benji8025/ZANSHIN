-- Operación de cobro acordada con Dirección:
--  - Al confirmar una cita se pide al paciente un anticipo (por omisión 50 % del precio), de preferencia
--    por transferencia o tarjeta. El anticipo es un pago ligado a la cita; al atenderse, se aplica al cargo
--    de la sesión como cualquier saldo a favor.
--  - Honorarios: se pagan por paciente atendido; las inasistencias ya no cuentan por omisión.

ALTER TABLE clinics
  ADD COLUMN deposit_pct integer NOT NULL DEFAULT 50 CHECK (deposit_pct BETWEEN 0 AND 100),
  ADD COLUMN payment_instructions text CHECK (length(payment_instructions) <= 1000);   -- CLABE, banco, liga de pago…
ALTER TABLE clinics ALTER COLUMN fees_include_no_shows SET DEFAULT false;
UPDATE clinics SET fees_include_no_shows = false;

ALTER TABLE payments ADD COLUMN appointment_id uuid REFERENCES appointments(id);
CREATE INDEX payments_appointment ON payments (appointment_id) WHERE appointment_id IS NOT NULL AND voided_at IS NULL;

-- El anticipo debe ser de una cita del mismo paciente.
CREATE FUNCTION payment_appointment_check() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.appointment_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM appointments a WHERE a.id = NEW.appointment_id AND a.patient_id = NEW.patient_id) THEN
    RAISE EXCEPTION 'La cita no es de este paciente' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_appointment BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payment_appointment_check();

-- Anticipo de una cita: cuánto se pide y cuánto se ha pagado. Si un paquete vigente la cubre, no se pide.
-- Lo usan Recepción y Dirección, y la página pública del recordatorio (sin usuario). Los clínicos no ven montos.
CREATE FUNCTION appointment_deposit(p_id uuid)
RETURNS TABLE (pct integer, price numeric, required numeric, paid numeric, by_package boolean, instructions text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT c.deposit_pct, st.price_mxn,
         CASE WHEN k.id IS NOT NULL OR st.price_mxn IS NULL THEN 0 ELSE round(st.price_mxn * c.deposit_pct / 100.0, 2) END,
         coalesce((SELECT sum(py.amount) FROM payments py WHERE py.appointment_id = a.id AND py.voided_at IS NULL), 0),
         k.id IS NOT NULL, c.payment_instructions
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
