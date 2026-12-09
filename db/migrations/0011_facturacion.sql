-- Fase 5d: facturación electrónica (CFDI 4.0) a través de un PAC.
-- Se factura lo cobrado (método PUE): una factura por pago a petición del paciente,
-- y una factura global mensual a «público en general» con los pagos que nadie pidió facturar.
-- El timbrado lo hace el PAC; aquí se guarda el XML timbrado y una copia de lo facturado.

CREATE TYPE tax_treatment  AS ENUM ('IVA16', 'EXENTO');
CREATE TYPE invoice_kind   AS ENUM ('PACIENTE', 'GLOBAL');
CREATE TYPE invoice_status AS ENUM ('VIGENTE', 'CANCELACION_PENDIENTE', 'CANCELADA');

-- Datos fiscales del emisor (una sola razón social por clínica, D10).
ALTER TABLE clinics
  ADD COLUMN tax_regime          text CHECK (tax_regime ~ '^\d{3}$'),
  ADD COLUMN tax_zip             text CHECK (tax_zip ~ '^\d{5}$'),
  ADD COLUMN invoice_series      text NOT NULL DEFAULT 'A' CHECK (invoice_series ~ '^[A-Z]{1,10}$'),
  ADD COLUMN global_series       text NOT NULL DEFAULT 'G' CHECK (global_series ~ '^[A-Z]{1,10}$'),
  ADD COLUMN default_product_key text CHECK (default_product_key ~ '^\d{8}$'),
  ADD COLUMN default_tax         tax_treatment NOT NULL DEFAULT 'IVA16',
  ADD CONSTRAINT clinics_series_distinct CHECK (invoice_series <> global_series);

-- Clave SAT e IVA por servicio (si faltan, se usan las de la clínica).
ALTER TABLE service_types
  ADD COLUMN sat_product_key text CHECK (sat_product_key ~ '^\d{8}$'),
  ADD COLUMN tax             tax_treatment;

-- Datos fiscales de quien pide la factura (el paciente, su madre, su empresa…). Varios por paciente.
CREATE TABLE patient_tax_profiles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  patient_id  uuid NOT NULL REFERENCES patients(id),
  rfc         text NOT NULL CHECK (rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
  legal_name  text NOT NULL CHECK (length(legal_name) BETWEEN 2 AND 254),
  tax_regime  text NOT NULL CHECK (tax_regime ~ '^\d{3}$'),
  zip         text NOT NULL CHECK (zip ~ '^\d{5}$'),
  cfdi_use    text NOT NULL CHECK (cfdi_use ~ '^[A-Z]{1,2}\d{2}$'),
  email       citext CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX patient_tax_profiles_patient ON patient_tax_profiles (patient_id) WHERE archived_at IS NULL;

CREATE TABLE invoices (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id         uuid NOT NULL REFERENCES clinics(id),
  kind              invoice_kind NOT NULL,
  patient_id        uuid REFERENCES patients(id),
  tax_profile_id    uuid REFERENCES patient_tax_profiles(id),
  series            text NOT NULL,
  folio             text NOT NULL,
  status            invoice_status NOT NULL DEFAULT 'VIGENTE',
  uuid              uuid NOT NULL,                       -- folio fiscal
  provider_id       text,                                -- id del CFDI en el PAC
  issued_at         timestamptz NOT NULL,                -- fecha del comprobante
  stamped_at        timestamptz NOT NULL,                -- fecha de timbrado (SAT)
  sat_cert          text,                                -- certificado del SAT
  seal_tail         text NOT NULL,                       -- últimos 8 caracteres del sello (para el QR)
  emitter           jsonb NOT NULL,                      -- rfc, nombre, régimen, cp
  receiver          jsonb NOT NULL,                      -- rfc, nombre, régimen, cp, uso, correo
  payment_form      text NOT NULL CHECK (payment_form ~ '^\d{2}$'),
  subtotal          numeric(12,2) NOT NULL CHECK (subtotal >= 0),
  iva               numeric(12,2) NOT NULL CHECK (iva >= 0),
  total             numeric(12,2) NOT NULL CHECK (total > 0),
  global_year       integer,
  global_month      integer CHECK (global_month BETWEEN 1 AND 12),
  replaces_id       uuid REFERENCES invoices(id),        -- sustituye a una factura (relación 04)
  xml               text NOT NULL,
  simulated         boolean NOT NULL,
  issued_by         uuid NOT NULL REFERENCES users(id),
  emailed_at        timestamptz,
  cancel_motive     text CHECK (cancel_motive IN ('01', '02', '03', '04')),
  cancel_reason     text CHECK (length(cancel_reason) <= 500),
  cancel_requested_by uuid REFERENCES users(id),
  cancel_requested_at timestamptz,
  replaced_by_id    uuid REFERENCES invoices(id),
  cancel_error      text CHECK (length(cancel_error) <= 500),
  cancelled_at      timestamptz,
  UNIQUE (clinic_id, series, folio),
  UNIQUE (uuid),
  CHECK ((kind = 'PACIENTE') = (patient_id IS NOT NULL AND tax_profile_id IS NOT NULL)),
  CHECK ((kind = 'GLOBAL') = (global_year IS NOT NULL AND global_month IS NOT NULL)),
  CHECK (abs(subtotal + iva - total) < 0.005),
  CHECK ((status = 'CANCELADA') = (cancelled_at IS NOT NULL)),
  CHECK (status = 'VIGENTE' OR cancel_motive IS NOT NULL),
  CHECK (cancel_motive IS DISTINCT FROM '01' OR replaced_by_id IS NOT NULL)
);
CREATE INDEX invoices_patient ON invoices (patient_id, issued_at DESC);
CREATE INDEX invoices_issued ON invoices (clinic_id, issued_at DESC);
-- Una sola factura global vigente por mes.
CREATE UNIQUE INDEX invoices_one_global ON invoices (clinic_id, global_year, global_month) WHERE kind = 'GLOBAL' AND status <> 'CANCELADA';

-- Conceptos facturados: copia fija de lo que se timbró.
CREATE TABLE invoice_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id),
  invoice_id   uuid NOT NULL REFERENCES invoices(id),
  payment_id   uuid NOT NULL REFERENCES payments(id),
  position     integer NOT NULL,
  ident        text,                                    -- NoIdentificacion (folio del recibo)
  product_key  text NOT NULL CHECK (product_key ~ '^\d{8}$'),
  unit_key     text NOT NULL,
  description  text NOT NULL CHECK (length(description) BETWEEN 1 AND 1000),
  quantity     numeric(12,2) NOT NULL CHECK (quantity > 0),
  unit_price   numeric(14,6) NOT NULL CHECK (unit_price >= 0),
  subtotal     numeric(12,2) NOT NULL CHECK (subtotal >= 0),
  tax          tax_treatment NOT NULL,
  iva          numeric(12,2) NOT NULL CHECK (iva >= 0),
  total        numeric(12,2) NOT NULL CHECK (total >= 0),
  active       boolean NOT NULL DEFAULT true,           -- false cuando la factura se cancela o sustituye
  UNIQUE (invoice_id, position)
);
CREATE INDEX invoice_items_payment ON invoice_items (payment_id) WHERE active;
-- Un pago solo puede estar en una factura vigente (individual o global). La global puede tener
-- dos conceptos del mismo pago (uno por tasa de IVA), así que no basta un índice único.
CREATE FUNCTION invoice_items_unique_payment() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('invoice-payment:' || NEW.payment_id::text));
  IF NEW.active AND EXISTS (SELECT 1 FROM invoice_items i WHERE i.payment_id = NEW.payment_id AND i.active AND i.invoice_id <> NEW.invoice_id) THEN
    RAISE EXCEPTION 'El pago ya está en una factura vigente' USING ERRCODE = '23505', CONSTRAINT = 'invoice_items_payment_invoiced';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_items_payment BEFORE INSERT OR UPDATE OF active ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_items_unique_payment();

-- ---------------------------------------------------------------------
-- Inmutabilidad
-- ---------------------------------------------------------------------
CREATE FUNCTION enforce_invoice() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE
  v_mut constant text[] := ARRAY['status', 'emailed_at', 'cancel_motive', 'cancel_reason', 'cancel_requested_by', 'cancel_requested_at',
                                 'replaced_by_id', 'cancel_error', 'cancelled_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Una factura no se borra; se cancela ante el SAT' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - v_mut) IS DISTINCT FROM (to_jsonb(OLD) - v_mut) THEN
    RAISE EXCEPTION 'Una factura timbrada no se modifica' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'CANCELADA' AND NEW.status <> 'CANCELADA' THEN
    RAISE EXCEPTION 'Una factura cancelada no se reactiva' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_rules BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION enforce_invoice();

CREATE FUNCTION enforce_invoice_item() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Un concepto facturado no se borra' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - 'active') IS DISTINCT FROM (to_jsonb(OLD) - 'active') OR (NEW.active AND NOT OLD.active) THEN
    RAISE EXCEPTION 'Un concepto facturado no se modifica' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_items_rules BEFORE UPDATE OR DELETE ON invoice_items FOR EACH ROW EXECUTE FUNCTION enforce_invoice_item();

-- Un pago facturado no se anula sin cancelar antes su factura.
CREATE FUNCTION payment_not_invoiced() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL
     AND EXISTS (SELECT 1 FROM invoice_items i WHERE i.payment_id = NEW.id AND i.active) THEN
    RAISE EXCEPTION 'El pago está facturado: cancela primero la factura' USING ERRCODE = '23505', CONSTRAINT = 'payments_invoiced';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payments_invoiced BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payment_not_invoiced();

CREATE FUNCTION enforce_tax_profile() RETURNS trigger LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Los datos fiscales no se borran; se archivan' USING ERRCODE = '42501'; END IF;
  IF (to_jsonb(NEW) - 'archived_at') IS DISTINCT FROM (to_jsonb(OLD) - 'archived_at') THEN
    RAISE EXCEPTION 'Los datos fiscales usados en facturas no se editan: archiva estos y captura unos nuevos' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tax_profiles_rules BEFORE UPDATE OR DELETE ON patient_tax_profiles FOR EACH ROW EXECUTE FUNCTION enforce_tax_profile();

-- ---------------------------------------------------------------------
-- Bitácora, RLS y permisos
-- ---------------------------------------------------------------------
CREATE TRIGGER audit_patient_tax_profiles AFTER INSERT OR UPDATE ON patient_tax_profiles FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_invoices AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

ALTER TABLE patient_tax_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices             ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_items        ENABLE ROW LEVEL SECURITY;

-- Igual que cobros: solo Recepción y Dirección.
CREATE POLICY tax_profiles_read ON patient_tax_profiles FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY tax_profiles_insert ON patient_tax_profiles FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND app_is_front_desk() AND created_by = app_user_id() AND archived_at IS NULL);
CREATE POLICY tax_profiles_archive ON patient_tax_profiles FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY invoices_read ON invoices FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
-- La global solo la emite Dirección.
CREATE POLICY invoices_insert ON invoices FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND app_is_front_desk() AND issued_by = app_user_id() AND status = 'VIGENTE'
  AND (kind = 'PACIENTE' OR app_is('DIRECCION')));
CREATE POLICY invoices_update ON invoices FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk()
  AND (kind = 'PACIENTE' OR app_is('DIRECCION'))) WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY invoice_items_read ON invoice_items FOR SELECT USING (clinic_id = app_clinic_id() AND app_is_front_desk());
CREATE POLICY invoice_items_insert ON invoice_items FOR INSERT WITH CHECK (clinic_id = app_clinic_id() AND app_is_front_desk()
  AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id AND i.issued_by = app_user_id()));
CREATE POLICY invoice_items_release ON invoice_items FOR UPDATE USING (clinic_id = app_clinic_id() AND app_is_front_desk())
  WITH CHECK (clinic_id = app_clinic_id() AND NOT active);

GRANT SELECT, INSERT, UPDATE ON patient_tax_profiles, invoices, invoice_items TO clinica_app;
