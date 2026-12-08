-- Ajustes de operación tras definir con Dirección:
--  1. Honorarios: cada profesional recibe un porcentaje (definido por Dirección) del monto fijo de cada sesión.
--  2. Facturación: Recepción emite el CFDI en el portal del SAT; el sistema prepara la solicitud con los datos
--     y después se registra el XML que entrega el SAT. El PAC queda como modo opcional.
--  3. La factura global la puede preparar Recepción (no solo Dirección).
--  4. Un pago que ya está en la global se puede facturar a nombre del paciente (luego se sustituye la global).
--  5. Multa por inasistencia: el porcentaje puede pasar de 100 % (sesión + 50 % de multa = 150 %).

-- ---------------------------------------------------------------------
-- 5. Multa por inasistencia
-- ---------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'clinics'::regclass AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%no_show_fee_pct%' LOOP
    EXECUTE format('ALTER TABLE clinics DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE clinics ADD CONSTRAINT clinics_no_show_fee_pct CHECK (no_show_fee_pct BETWEEN 0 AND 200);

CREATE OR REPLACE FUNCTION billing_on_appointment() RETURNS trigger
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
    VALUES (NEW.clinic_id, NEW.patient_id, 'INASISTENCIA',
            CASE WHEN v_pct > 100 THEN 'Inasistencia: ' || v_st.name || ' (sesión + ' || (v_pct - 100) || ' % de multa)'
                 WHEN v_pct = 100 THEN 'Inasistencia: ' || v_st.name
                 ELSE 'Inasistencia: ' || v_st.name || ' (' || v_pct || ' %)' END,
            v_date, NEW.id, NEW.professional_id, NEW.service_type_id, round(v_st.price_mxn * v_pct / 100.0, 2), true, app_user_id());
  END IF;
  RETURN NULL;
END;
$$;

-- ---------------------------------------------------------------------
-- 1. Honorarios
-- ---------------------------------------------------------------------
-- Porcentaje de cada profesional con vigencia: un cambio no altera lo ya calculado de meses anteriores.
CREATE TABLE professional_fee_rates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  pct         numeric(5,2) NOT NULL CHECK (pct BETWEEN 0 AND 100),
  valid_from  date NOT NULL,
  note        text CHECK (length(note) <= 300),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, valid_from)
);
-- ¿Las inasistencias cobradas cuentan para honorarios? (por omisión sí: el profesional reservó el espacio)
ALTER TABLE clinics ADD COLUMN fees_include_no_shows boolean NOT NULL DEFAULT true;

CREATE TRIGGER audit_professional_fee_rates AFTER INSERT OR UPDATE OR DELETE ON professional_fee_rates
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
ALTER TABLE professional_fee_rates ENABLE ROW LEVEL SECURITY;
-- Dirección ve y define todos; cada profesional ve solo el suyo.
CREATE POLICY fee_rates_read ON professional_fee_rates FOR SELECT
  USING (clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR user_id = app_user_id()));
CREATE POLICY fee_rates_write ON professional_fee_rates FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION') AND created_by = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON professional_fee_rates TO clinica_app;

-- Renglones de honorarios: una sesión (o inasistencia cobrada) atendida por un profesional.
-- La base es el monto fijo de la sesión tras descuento; una sesión cubierta por paquete vale
-- precio del paquete ÷ número de sesiones. Los cargos no los ve el profesional por RLS, de ahí SECURITY DEFINER:
-- la función solo devuelve renglones propios salvo a Dirección.
CREATE FUNCTION fee_lines(p_from date, p_to date)
RETURNS TABLE (charge_id uuid, professional_id uuid, service_date date, kind charge_kind, patient_id uuid, patient_name text,
               description text, base numeric, pct numeric, fee numeric, collected numeric, by_package boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT c.id, c.professional_id, c.service_date, c.kind, c.patient_id, concat_ws(' ', p.first_name, p.last_name), c.description,
         b.base, r.pct, CASE WHEN r.pct IS NULL THEN NULL ELSE round(b.base * r.pct / 100, 2) END,
         CASE WHEN c.covered_by_package_id IS NOT NULL
              THEN least(b.base, round(coalesce((SELECT sum(x.amount) FROM payment_allocations x JOIN charges pc ON pc.id = x.charge_id
                                                  WHERE pc.package_id = c.covered_by_package_id AND pc.cancelled_at IS NULL), 0)
                                       / k.sessions_total, 2))
              ELSE coalesce((SELECT sum(x.amount) FROM payment_allocations x WHERE x.charge_id = c.id), 0) END,
         c.covered_by_package_id IS NOT NULL
    FROM charges c
    JOIN clinics cl ON cl.id = c.clinic_id
    JOIN patients p ON p.id = c.patient_id
    LEFT JOIN patient_packages k ON k.id = c.covered_by_package_id
    CROSS JOIN LATERAL (SELECT CASE WHEN k.id IS NOT NULL THEN round(k.price / k.sessions_total, 2) ELSE c.amount - c.discount END AS base) b
    LEFT JOIN LATERAL (SELECT fr.pct FROM professional_fee_rates fr WHERE fr.user_id = c.professional_id AND fr.valid_from <= c.service_date
                        ORDER BY fr.valid_from DESC LIMIT 1) r ON true
   WHERE c.clinic_id = app_clinic_id() AND c.cancelled_at IS NULL AND c.professional_id IS NOT NULL
     AND c.service_date BETWEEN p_from AND p_to
     AND (c.kind = 'SESION' OR (c.kind = 'INASISTENCIA' AND cl.fees_include_no_shows))
     AND (app_is('DIRECCION') OR c.professional_id = app_user_id())
$$;
REVOKE ALL ON FUNCTION fee_lines(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fee_lines(date, date) TO clinica_app;

-- ---------------------------------------------------------------------
-- 2. Facturas preparadas para el portal del SAT
-- ---------------------------------------------------------------------
ALTER TABLE invoices
  ALTER COLUMN uuid DROP NOT NULL,
  ALTER COLUMN stamped_at DROP NOT NULL,
  ALTER COLUMN seal_tail DROP NOT NULL,
  ALTER COLUMN xml DROP NOT NULL,
  ADD COLUMN via            text NOT NULL DEFAULT 'PAC' CHECK (via IN ('PAC', 'PORTAL_SAT')),
  ADD COLUMN sat_pdf        bytea CHECK (octet_length(sat_pdf) <= 5242880),   -- PDF que entrega el portal (opcional)
  ADD COLUMN registered_by  uuid REFERENCES users(id),
  ADD COLUMN registered_at  timestamptz,
  ADD COLUMN discarded_by   uuid REFERENCES users(id),
  ADD COLUMN discarded_at   timestamptz,
  ADD COLUMN discard_reason text CHECK (length(discard_reason) <= 500),
  ADD CONSTRAINT invoices_stamped CHECK (status IN ('POR_EMITIR', 'DESCARTADA')
    OR (uuid IS NOT NULL AND xml IS NOT NULL AND stamped_at IS NOT NULL AND seal_tail IS NOT NULL)),
  ADD CONSTRAINT invoices_discarded CHECK ((status = 'DESCARTADA') = (discarded_at IS NOT NULL)),
  ADD CONSTRAINT invoices_pending_portal CHECK (status <> 'POR_EMITIR' OR via = 'PORTAL_SAT');
ALTER TABLE invoices ALTER COLUMN via DROP DEFAULT;

-- «Si no está vigente, debe tener motivo de cancelación» no aplica a solicitudes.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'invoices'::regclass AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%cancel_motive IS NOT NULL%' LOOP
    EXECUTE format('ALTER TABLE invoices DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE invoices ADD CONSTRAINT invoices_cancel_motive
  CHECK (status IN ('VIGENTE', 'POR_EMITIR', 'DESCARTADA') OR cancel_motive IS NOT NULL);

-- Sustituir una global: la nueva se liga a la anterior antes de existir (la FK se revisa al confirmar).
ALTER TABLE invoices ALTER CONSTRAINT invoices_replaced_by_id_fkey DEFERRABLE INITIALLY DEFERRED;
DROP INDEX invoices_one_global;
CREATE UNIQUE INDEX invoices_one_global ON invoices (clinic_id, global_year, global_month)
  WHERE kind = 'GLOBAL' AND status NOT IN ('CANCELADA', 'DESCARTADA') AND replaced_by_id IS NULL;
CREATE INDEX invoices_pending ON invoices (clinic_id, issued_at) WHERE status = 'POR_EMITIR';

CREATE OR REPLACE FUNCTION enforce_invoice() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_mut constant text[] := ARRAY['status', 'emailed_at', 'cancel_motive', 'cancel_reason', 'cancel_requested_by', 'cancel_requested_at',
                                 'replaced_by_id', 'cancel_error', 'cancelled_at', 'sat_pdf'];
  -- Lo que llega del SAT al registrar una solicitud, o al descartarla.
  v_reg constant text[] := ARRAY['uuid', 'xml', 'stamped_at', 'sat_cert', 'seal_tail', 'issued_at', 'registered_by', 'registered_at',
                                 'discarded_by', 'discarded_at', 'discard_reason'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una factura no se borra; se cancela ante el SAT' USING ERRCODE = '42501'; END IF;
  IF OLD.status = 'POR_EMITIR' THEN
    IF NEW.status NOT IN ('POR_EMITIR', 'VIGENTE', 'DESCARTADA') THEN
      RAISE EXCEPTION 'Una solicitud se registra o se descarta' USING ERRCODE = '42501';
    END IF;
    IF (to_jsonb(NEW) - v_mut - v_reg) IS DISTINCT FROM (to_jsonb(OLD) - v_mut - v_reg) THEN
      RAISE EXCEPTION 'Los datos de una solicitud no se modifican: descártala y prepara otra' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'DESCARTADA' THEN RAISE EXCEPTION 'Una solicitud descartada no se modifica' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - v_mut) IS DISTINCT FROM (to_jsonb(OLD) - v_mut) THEN
    RAISE EXCEPTION 'Una factura timbrada no se modifica' USING ERRCODE = '42501';
  END IF;
  IF OLD.sat_pdf IS NOT NULL AND NEW.sat_pdf IS DISTINCT FROM OLD.sat_pdf THEN
    RAISE EXCEPTION 'El PDF del SAT ya se guardó' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IN ('POR_EMITIR', 'DESCARTADA') THEN RAISE EXCEPTION 'Una factura timbrada no vuelve a ser solicitud' USING ERRCODE = '42501'; END IF;
  IF OLD.status = 'CANCELADA' AND NEW.status <> 'CANCELADA' THEN
    RAISE EXCEPTION 'Una factura cancelada no se reactiva' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------
-- 4. Un pago: a lo sumo una factura vigente a nombre de alguien y una global.
-- Si se factura a nombre del paciente un pago que ya estaba en la global, la global se sustituye después.
-- Mientras una sustituta no se emite, la factura anterior sigue vigente con los mismos pagos.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION invoice_items_unique_payment() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE v_kind invoice_kind;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('invoice-payment:' || NEW.payment_id::text));
  SELECT kind INTO v_kind FROM invoices WHERE id = NEW.invoice_id;
  IF NEW.active AND EXISTS (SELECT 1 FROM invoice_items i JOIN invoices v ON v.id = i.invoice_id
                             WHERE i.payment_id = NEW.payment_id AND i.active AND i.invoice_id <> NEW.invoice_id AND v.kind = v_kind
                               -- la factura que esta sustituye conserva sus pagos hasta que se cancele
                               AND v.replaced_by_id IS DISTINCT FROM NEW.invoice_id) THEN
    RAISE EXCEPTION 'El pago ya está en una factura vigente' USING ERRCODE = '23505', CONSTRAINT = 'invoice_items_payment_invoiced';
  END IF;
  RETURN NEW;
END;
$$;
-- La función corre con los permisos de quien inserta; la RLS de invoices ya deja leer a Recepción y Dirección.

-- ---------------------------------------------------------------------
-- 3. La global también la prepara Recepción
-- ---------------------------------------------------------------------
DROP POLICY invoices_insert ON invoices;
DROP POLICY invoices_update ON invoices;
CREATE POLICY invoices_insert ON invoices FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND app_is_front_desk() AND issued_by = app_user_id() AND status IN ('POR_EMITIR', 'VIGENTE'));
CREATE POLICY invoices_update ON invoices FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id());
