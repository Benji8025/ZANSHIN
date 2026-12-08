-- Fase 5a: cobros, paquetes de sesiones, pagos y corte de caja.
-- Reglas:
--  * Los cargos de sesión los crea la base de datos al marcar la cita como «Asistió» (no depende de quién la marque).
--  * Cargos y pagos no se borran ni se editan: se cancelan o anulan con motivo. Un cargo solo admite descuento.
--  * Los pagos se aplican solos a los cargos abiertos más antiguos; lo que sobra queda como saldo a favor
--    y se aplica al siguiente cargo. La aplicación la hacen funciones de la base, nunca la aplicación.
--  * Un pago en efectivo pertenece a una caja abierta; la caja se cierra con conteo y diferencia.

CREATE TYPE charge_kind    AS ENUM ('SESION', 'INASISTENCIA', 'PAQUETE', 'OTRO');
CREATE TYPE payment_method AS ENUM ('EFECTIVO', 'TRANSFERENCIA', 'TARJETA_DEBITO', 'TARJETA_CREDITO', 'OTRO');

-- Política de inasistencia: porcentaje del precio del servicio que se cobra si el paciente no asiste (0 = no se cobra).
ALTER TABLE clinics ADD COLUMN no_show_fee_pct integer NOT NULL DEFAULT 0 CHECK (no_show_fee_pct BETWEEN 0 AND 100);

-- ---------------------------------------------------------------------
-- Caja
-- ---------------------------------------------------------------------
CREATE TABLE cash_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id       uuid NOT NULL REFERENCES clinics(id),
  opened_by       uuid NOT NULL REFERENCES users(id),
  opened_at       timestamptz NOT NULL DEFAULT now(),
  opening_amount  numeric(10,2) NOT NULL CHECK (opening_amount >= 0),
  closed_by       uuid REFERENCES users(id),
  closed_at       timestamptz,
  expected_amount numeric(10,2),
  counted_amount  numeric(10,2) CHECK (counted_amount >= 0),
  close_notes     text CHECK (length(close_notes) <= 1000),
  CHECK ((closed_at IS NULL) = (closed_by IS NULL) AND (closed_at IS NULL) = (counted_amount IS NULL) AND (closed_at IS NULL) = (expected_amount IS NULL))
);
-- Una sola caja abierta por clínica.
CREATE UNIQUE INDEX cash_sessions_one_open ON cash_sessions (clinic_id) WHERE closed_at IS NULL;

-- ---------------------------------------------------------------------
-- Paquetes de sesiones
-- ---------------------------------------------------------------------
CREATE TABLE patient_packages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  name             text NOT NULL CHECK (length(name) BETWEEN 3 AND 120),
  service_type_id  uuid REFERENCES service_types(id),   -- NULL: cualquier servicio de la disciplina
  discipline       discipline NOT NULL,
  sessions_total   integer NOT NULL CHECK (sessions_total BETWEEN 1 AND 60),
  price            numeric(10,2) NOT NULL CHECK (price >= 0),
  expires_on       date,
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_at     timestamptz,
  cancelled_by     uuid REFERENCES users(id),
  cancel_reason    text CHECK (length(cancel_reason) <= 500),
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL))
);
CREATE INDEX ON patient_packages (patient_id);

-- ---------------------------------------------------------------------
-- Cargos
-- ---------------------------------------------------------------------
CREATE TABLE charges (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id             uuid NOT NULL REFERENCES clinics(id),
  patient_id            uuid NOT NULL REFERENCES patients(id),
  kind                  charge_kind NOT NULL,
  description           text NOT NULL CHECK (length(description) BETWEEN 3 AND 200),
  service_date          date NOT NULL,
  appointment_id        uuid REFERENCES appointments(id),
  professional_id       uuid REFERENCES users(id),
  service_type_id       uuid REFERENCES service_types(id),
  package_id            uuid REFERENCES patient_packages(id),          -- PAQUETE: el paquete vendido
  covered_by_package_id uuid REFERENCES patient_packages(id),          -- SESION cubierta por un paquete
  amount                numeric(10,2) NOT NULL CHECK (amount >= 0),
  discount              numeric(10,2) NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= amount),
  discount_reason       text CHECK (length(discount_reason) <= 300),
  auto                  boolean NOT NULL DEFAULT false,                 -- creado por la agenda
  created_by            uuid REFERENCES users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  cancelled_at          timestamptz,
  cancelled_by          uuid REFERENCES users(id),
  cancel_reason         text CHECK (length(cancel_reason) <= 500),
  CHECK (discount = 0 OR discount_reason IS NOT NULL),
  CHECK ((kind = 'PAQUETE') = (package_id IS NOT NULL)),
  CHECK (covered_by_package_id IS NULL OR kind = 'SESION'),
  CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE INDEX ON charges (patient_id, service_date);
-- Una cita genera a lo sumo un cargo vigente.
CREATE UNIQUE INDEX charges_one_per_appointment ON charges (appointment_id) WHERE appointment_id IS NOT NULL AND cancelled_at IS NULL;

-- ---------------------------------------------------------------------
-- Pagos y su aplicación a cargos
-- ---------------------------------------------------------------------
CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  folio            text NOT NULL,
  amount           numeric(10,2) NOT NULL CHECK (amount > 0),
  method           payment_method NOT NULL,
  reference        text CHECK (length(reference) <= 120),     -- referencia de transferencia o últimos 4 dígitos
  payer_name       text CHECK (length(payer_name) <= 200),
  notes            text CHECK (length(notes) <= 500),
  cash_session_id  uuid REFERENCES cash_sessions(id),
  received_by      uuid NOT NULL REFERENCES users(id),
  received_at      timestamptz NOT NULL DEFAULT now(),
  voided_at        timestamptz,
  voided_by        uuid REFERENCES users(id),
  void_reason      text CHECK (length(void_reason) <= 500),
  UNIQUE (clinic_id, folio),
  CHECK ((method = 'EFECTIVO') = (cash_session_id IS NOT NULL)),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX ON payments (patient_id, received_at);
CREATE INDEX ON payments (clinic_id, received_at);

CREATE TABLE payment_allocations (
  id          bigserial PRIMARY KEY,
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  payment_id  uuid NOT NULL REFERENCES payments(id),
  charge_id   uuid NOT NULL REFERENCES charges(id),
  amount      numeric(10,2) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (payment_id, charge_id)
);
CREATE INDEX ON payment_allocations (charge_id);

-- ---------------------------------------------------------------------
-- Aplicación automática de pagos (FIFO)
-- ---------------------------------------------------------------------
CREATE FUNCTION billing_apply_credit(p_patient uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  p record;
  c record;
  v_left numeric(10,2);
  v_take numeric(10,2);
BEGIN
  -- Serializa por paciente para que dos operaciones simultáneas no apliquen el mismo saldo.
  PERFORM pg_advisory_xact_lock(hashtext('billing:' || p_patient::text));
  FOR p IN
    SELECT py.id, py.clinic_id, py.amount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = py.id), 0) AS remaining
      FROM payments py WHERE py.patient_id = p_patient AND py.voided_at IS NULL ORDER BY py.received_at, py.id
  LOOP
    v_left := p.remaining;
    CONTINUE WHEN v_left <= 0;
    FOR c IN
      SELECT ch.id, ch.amount - ch.discount - coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.charge_id = ch.id), 0) AS outstanding
        FROM charges ch WHERE ch.patient_id = p_patient AND ch.cancelled_at IS NULL ORDER BY ch.service_date, ch.created_at, ch.id
    LOOP
      EXIT WHEN v_left <= 0;
      CONTINUE WHEN c.outstanding <= 0;
      v_take := least(v_left, c.outstanding);
      INSERT INTO payment_allocations (clinic_id, payment_id, charge_id, amount) VALUES (p.clinic_id, p.id, c.id, v_take)
      ON CONFLICT (payment_id, charge_id) DO UPDATE SET amount = payment_allocations.amount + EXCLUDED.amount;
      v_left := v_left - v_take;
    END LOOP;
  END LOOP;
END;
$$;

-- Rehace la aplicación de todo el paciente (tras cancelar, anular o descontar).
CREATE FUNCTION billing_reallocate(p_patient uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('billing:' || p_patient::text));
  DELETE FROM payment_allocations a USING payments p WHERE a.payment_id = p.id AND p.patient_id = p_patient;
  PERFORM billing_apply_credit(p_patient);
END;
$$;

-- ---------------------------------------------------------------------
-- Inmutabilidad
-- ---------------------------------------------------------------------
CREATE FUNCTION enforce_charge() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un cargo no se borra; se cancela con motivo' USING ERRCODE = '42501'; END IF;
  IF OLD.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'El cargo ya está cancelado' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - 'discount' - 'discount_reason' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
     IS DISTINCT FROM (to_jsonb(OLD) - 'discount' - 'discount_reason' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'Un cargo no se modifica: solo admite descuento o cancelación' USING ERRCODE = '42501';
  END IF;
  IF NEW.discount < OLD.discount THEN RAISE EXCEPTION 'El descuento no se puede reducir' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER charges_rules BEFORE UPDATE OR DELETE ON charges FOR EACH ROW EXECUTE FUNCTION enforce_charge();

CREATE FUNCTION enforce_payment() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un pago no se borra; se anula con motivo' USING ERRCODE = '42501'; END IF;
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL
     OR (to_jsonb(NEW) - 'voided_at' - 'voided_by' - 'void_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'voided_at' - 'voided_by' - 'void_reason') THEN
    RAISE EXCEPTION 'Un pago no se modifica; solo se anula con motivo' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_rules BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION enforce_payment();

CREATE FUNCTION enforce_package() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un paquete no se borra; se cancela' USING ERRCODE = '42501'; END IF;
  IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL
     OR (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') IS DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'Un paquete no se modifica; solo se cancela' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER packages_rules BEFORE UPDATE OR DELETE ON patient_packages FOR EACH ROW EXECUTE FUNCTION enforce_package();

CREATE FUNCTION enforce_cash_session() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.closed_at IS NOT NULL
     OR (to_jsonb(NEW) - 'closed_by' - 'closed_at' - 'expected_amount' - 'counted_amount' - 'close_notes')
        IS DISTINCT FROM (to_jsonb(OLD) - 'closed_by' - 'closed_at' - 'expected_amount' - 'counted_amount' - 'close_notes') THEN
    RAISE EXCEPTION 'Una caja cerrada no cambia' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER cash_sessions_rules BEFORE UPDATE OR DELETE ON cash_sessions FOR EACH ROW EXECUTE FUNCTION enforce_cash_session();

-- Efectivo solo en la caja abierta.
CREATE FUNCTION enforce_cash_payment() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.cash_session_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM cash_sessions s WHERE s.id = NEW.cash_session_id AND s.clinic_id = NEW.clinic_id AND s.closed_at IS NULL) THEN
    RAISE EXCEPTION 'Para recibir efectivo hay que abrir la caja' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_cash BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION enforce_cash_payment();

-- Recalcular la aplicación cuando cambian cargos o pagos.
CREATE FUNCTION billing_after_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF TG_OP = 'INSERT' THEN PERFORM billing_apply_credit(NEW.patient_id);
  ELSE PERFORM billing_reallocate(NEW.patient_id);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER charges_allocate AFTER INSERT OR UPDATE ON charges FOR EACH ROW EXECUTE FUNCTION billing_after_change();
CREATE TRIGGER payments_allocate AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION billing_after_change();

-- ---------------------------------------------------------------------
-- Cargos automáticos desde la agenda
-- ---------------------------------------------------------------------
CREATE FUNCTION billing_on_appointment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_st service_types;
  v_tz text;
  v_pct integer;
  v_date date;
  v_pkg uuid;
BEGIN
  IF NEW.status = OLD.status OR NEW.status NOT IN ('ASISTIO', 'NO_ASISTIO') AND OLD.status NOT IN ('ASISTIO', 'NO_ASISTIO') THEN
    RETURN NULL;
  END IF;
  -- Lo que hubiera generado el status anterior deja de valer.
  UPDATE charges SET cancelled_at = now(), cancelled_by = app_user_id(),
         cancel_reason = 'La cita cambió de «' || OLD.status || '» a «' || NEW.status || '»'
   WHERE appointment_id = NEW.id AND cancelled_at IS NULL AND auto;

  SELECT * INTO v_st FROM service_types WHERE id = NEW.service_type_id;
  SELECT timezone, no_show_fee_pct INTO v_tz, v_pct FROM clinics WHERE id = NEW.clinic_id;
  v_date := (lower(NEW.period) AT TIME ZONE v_tz)::date;
  IF v_st.price_mxn IS NULL THEN RETURN NULL; END IF;   -- sin precio: Recepción lo resuelve (cuentas sin cargo)

  IF NEW.status = 'ASISTIO' THEN
    SELECT pk.id INTO v_pkg FROM patient_packages pk
     WHERE pk.patient_id = NEW.patient_id AND pk.cancelled_at IS NULL
       AND (pk.expires_on IS NULL OR pk.expires_on >= v_date)
       AND (pk.service_type_id = NEW.service_type_id OR (pk.service_type_id IS NULL AND pk.discipline = v_st.discipline))
       AND pk.sessions_total > (SELECT count(*) FROM charges c WHERE c.covered_by_package_id = pk.id AND c.cancelled_at IS NULL)
     ORDER BY pk.created_at LIMIT 1;
    INSERT INTO charges (clinic_id, patient_id, kind, description, service_date, appointment_id, professional_id, service_type_id,
                         covered_by_package_id, amount, discount, discount_reason, auto, created_by)
    VALUES (NEW.clinic_id, NEW.patient_id, 'SESION', v_st.name, v_date, NEW.id, NEW.professional_id, NEW.service_type_id,
            v_pkg, v_st.price_mxn, CASE WHEN v_pkg IS NULL THEN 0 ELSE v_st.price_mxn END,
            CASE WHEN v_pkg IS NULL THEN NULL ELSE 'Cubierta por paquete' END, true, app_user_id());
  ELSIF NEW.status = 'NO_ASISTIO' AND v_pct > 0 THEN
    INSERT INTO charges (clinic_id, patient_id, kind, description, service_date, appointment_id, professional_id, service_type_id,
                         amount, auto, created_by)
    VALUES (NEW.clinic_id, NEW.patient_id, 'INASISTENCIA', 'Inasistencia: ' || v_st.name, v_date, NEW.id, NEW.professional_id,
            NEW.service_type_id, round(v_st.price_mxn * v_pct / 100.0, 2), true, app_user_id());
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER appointments_billing AFTER UPDATE OF status ON appointments FOR EACH ROW EXECUTE FUNCTION billing_on_appointment();

-- ---------------------------------------------------------------------
-- Bitácora, RLS y permisos
-- ---------------------------------------------------------------------
CREATE TRIGGER audit_cash_sessions AFTER INSERT OR UPDATE ON cash_sessions FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_patient_packages AFTER INSERT OR UPDATE ON patient_packages FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_charges AFTER INSERT OR UPDATE ON charges FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_payments AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

ALTER TABLE cash_sessions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE patient_packages    ENABLE ROW LEVEL SECURITY;
ALTER TABLE charges             ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments            ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_allocations ENABLE ROW LEVEL SECURITY;

-- Solo Recepción y Dirección manejan dinero; los clínicos no ven cuentas.
CREATE POLICY cash_read ON cash_sessions FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY cash_open ON cash_sessions FOR INSERT WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk() AND opened_by = app_user_id());
CREATE POLICY cash_close ON cash_sessions FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND closed_by = app_user_id());

CREATE POLICY packages_read ON patient_packages FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY packages_insert ON patient_packages FOR INSERT WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk() AND created_by = app_user_id());
CREATE POLICY packages_cancel ON patient_packages FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND cancelled_by = app_user_id());

CREATE POLICY charges_read ON charges FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY charges_insert ON charges FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND app_is_front_desk() AND created_by = app_user_id() AND NOT auto);
CREATE POLICY charges_update ON charges FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY payments_read ON payments FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY payments_insert ON payments FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND app_is_front_desk() AND received_by = app_user_id() AND voided_at IS NULL);
CREATE POLICY payments_void ON payments FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND voided_by = app_user_id());

CREATE POLICY allocations_read ON payment_allocations FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());

GRANT SELECT, INSERT, UPDATE ON cash_sessions, patient_packages, charges, payments TO clinica_app;
GRANT SELECT ON payment_allocations TO clinica_app;
