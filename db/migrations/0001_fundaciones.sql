-- =====================================================================
-- 0001 · Fundaciones
-- Identidad, roles, sesiones, pacientes (mínimo), equipo tratante,
-- funciones de contexto para RLS y bitácora de auditoría encadenada.
--
-- Modelo de seguridad:
--   * La API se conecta como `clinica_app` (sin BYPASSRLS, no es dueña
--     de las tablas) y en cada transacción fija:
--       SET LOCAL app.user_id, app.clinic_id, app.roles
--   * Las políticas RLS repiten las reglas del módulo de políticas de la
--     API: si la API tiene un bug en un filtro, la base no devuelve filas.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS audit;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
CREATE TYPE app_role AS ENUM ('DIRECCION', 'RECEPCION', 'PSICOLOGIA', 'PSIQUIATRIA');
CREATE TYPE user_status AS ENUM ('ACTIVO', 'INACTIVO');
CREATE TYPE discipline AS ENUM ('PSICOLOGIA', 'PSIQUIATRIA');
CREATE TYPE patient_status AS ENUM (
  'PENDIENTE_PRIMERA_VEZ', 'ACTIVO', 'EN_PAUSA', 'SEGUIMIENTO', 'ALTA', 'BAJA'
);
CREATE TYPE assignment_status AS ENUM ('ACTIVO', 'EN_PAUSA', 'SEGUIMIENTO', 'ALTA', 'BAJA');

-- ---------------------------------------------------------------------
-- Contexto de la petición (lo fija la API con SET LOCAL)
-- ---------------------------------------------------------------------
CREATE FUNCTION app_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_clinic_id() RETURNS uuid
  LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.clinic_id', true), '')::uuid $$;

CREATE FUNCTION app_is(r app_role) RETURNS boolean
  LANGUAGE sql STABLE AS
$$ SELECT r::text = ANY (string_to_array(coalesce(current_setting('app.roles', true), ''), ',')) $$;

-- ---------------------------------------------------------------------
-- Organización e identidad
-- ---------------------------------------------------------------------
CREATE TABLE clinics (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  legal_name  text,
  rfc         text,
  address     text,
  phone       text,
  email       citext,
  timezone    text NOT NULL DEFAULT 'America/Mexico_City',
  settings    jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  email       citext NOT NULL UNIQUE,
  full_name   text NOT NULL,
  phone       text,
  status      user_status NOT NULL DEFAULT 'ACTIVO',
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX ON users (clinic_id);

CREATE TABLE user_roles (
  user_id     uuid NOT NULL REFERENCES users(id),
  role        app_role NOT NULL,
  clinic_id   uuid NOT NULL REFERENCES clinics(id),
  granted_by  uuid REFERENCES users(id),
  granted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE professional_profiles (
  user_id              uuid PRIMARY KEY REFERENCES users(id),
  clinic_id            uuid NOT NULL REFERENCES clinics(id),
  discipline           discipline NOT NULL,
  display_name         text NOT NULL,           -- "Psic. Ana López", "Dr. Juan Pérez"
  professional_license text,                    -- cédula profesional
  specialty            text,
  specialty_license    text,                    -- cédula de especialidad
  institution          text,                    -- institución que expidió el título
  calendar_color       text NOT NULL DEFAULT '#4f46e5',
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Credenciales y sesiones: esquema `auth`, sin RLS, nunca expuesto a la UI.
CREATE TABLE auth.credentials (
  user_id          uuid PRIMARY KEY REFERENCES users(id),
  password_hash    text NOT NULL,                -- Argon2id
  must_change      boolean NOT NULL DEFAULT true,
  mfa_secret_enc   text,                         -- cifrado AES-256-GCM en la app
  mfa_enabled      boolean NOT NULL DEFAULT false,
  mfa_last_step    bigint,                       -- evita reutilizar un código TOTP
  failed_attempts  int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  password_changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth.sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  clinic_id     uuid NOT NULL REFERENCES clinics(id),
  token_hash    bytea NOT NULL UNIQUE,           -- sha256 del token de la cookie
  mfa_verified  boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            inet,
  user_agent    text
);
CREATE INDEX ON auth.sessions (user_id) WHERE revoked_at IS NULL;

-- Búsqueda para login (aún no hay contexto de usuario): SECURITY DEFINER
-- para no abrir RLS de `users` a peticiones anónimas.
CREATE FUNCTION auth.find_user_for_login(p_email citext)
RETURNS TABLE (user_id uuid, clinic_id uuid, status user_status, archived boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id, clinic_id, status, archived_at IS NOT NULL FROM users WHERE email = p_email $$;

-- ---------------------------------------------------------------------
-- Pacientes (capa administrativa mínima; se amplía en Fase 1)
-- ---------------------------------------------------------------------
CREATE TABLE patients (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  first_name       text NOT NULL,
  last_name        text NOT NULL,
  second_last_name text,
  birth_date       date,
  phone            text,
  email            citext,
  global_status    patient_status NOT NULL DEFAULT 'PENDIENTE_PRIMERA_VEZ',
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  archived_at      timestamptz
);
CREATE INDEX ON patients (clinic_id, last_name);

-- Equipo tratante: base de la "capa clínica compartida".
CREATE TABLE care_assignments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id        uuid NOT NULL REFERENCES clinics(id),
  patient_id       uuid NOT NULL REFERENCES patients(id),
  professional_id  uuid NOT NULL REFERENCES users(id),
  discipline       discipline NOT NULL,
  is_primary       boolean NOT NULL DEFAULT true,
  status           assignment_status NOT NULL DEFAULT 'ACTIVO',
  started_on       date NOT NULL DEFAULT current_date,
  ended_on         date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX care_assignments_one_open
  ON care_assignments (patient_id, professional_id) WHERE ended_on IS NULL;
CREATE INDEX ON care_assignments (professional_id) WHERE ended_on IS NULL;

-- ¿El usuario actual pertenece al equipo tratante (asignación abierta)?
-- SECURITY DEFINER para evitar recursión de RLS al usarse dentro de políticas.
CREATE FUNCTION app_is_care_team(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM care_assignments
     WHERE patient_id = p_patient
       AND professional_id = app_user_id()
       AND clinic_id = app_clinic_id()
       AND ended_on IS NULL
       AND status NOT IN ('ALTA', 'BAJA')
  )
$$;

-- ---------------------------------------------------------------------
-- Auditoría: solo inserción, encadenada por hash
-- ---------------------------------------------------------------------
CREATE TABLE audit.audit_log (
  id             bigserial PRIMARY KEY,
  clinic_id      uuid NOT NULL,
  occurred_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_user_id  uuid,
  actor_roles    text,
  action         text NOT NULL,      -- VIEW, CREATE, UPDATE, LOGIN, EXPORT, ...
  entity_type    text NOT NULL,
  entity_id      text,
  patient_id     uuid,
  access_basis   text,               -- PROPIO, EQUIPO_TRATANTE, CONCESION:<id>, DIRECCION, ...
  ip             inet,
  user_agent     text,
  request_id     text,
  details        jsonb NOT NULL DEFAULT '{}',  -- nunca contenido clínico
  prev_hash      bytea,
  hash           bytea NOT NULL
);
CREATE INDEX ON audit.audit_log (clinic_id, occurred_at DESC);
CREATE INDEX ON audit.audit_log (clinic_id, patient_id, occurred_at DESC);
CREATE INDEX ON audit.audit_log (clinic_id, actor_user_id, occurred_at DESC);

CREATE FUNCTION audit.row_digest(r audit.audit_log) RETURNS bytea
LANGUAGE sql IMMUTABLE AS
$$
  SELECT digest(concat_ws('|',
    r.id, r.clinic_id,
    to_char(r.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    r.actor_user_id, r.actor_roles, r.action, r.entity_type, r.entity_id,
    r.patient_id, r.access_basis, host(r.ip), r.user_agent, r.request_id,
    r.details::text, encode(r.prev_hash, 'hex')
  ), 'sha256')
$$;

-- Única vía de escritura para la app. Serializa por clínica para que la
-- cadena sea lineal.
CREATE FUNCTION audit.write(
  p_action text, p_entity_type text, p_entity_id text DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_access_basis text DEFAULT NULL,
  p_details jsonb DEFAULT '{}', p_ip inet DEFAULT NULL,
  p_user_agent text DEFAULT NULL, p_request_id text DEFAULT NULL,
  p_clinic_id uuid DEFAULT NULL, p_actor uuid DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, audit, pg_temp AS
$$
DECLARE
  v_clinic uuid := coalesce(p_clinic_id, app_clinic_id());
  v_row audit.audit_log;
BEGIN
  IF v_clinic IS NULL THEN
    RAISE EXCEPTION 'audit.write: clinic_id requerido';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || v_clinic::text, 0));

  v_row.id            := nextval('audit.audit_log_id_seq');
  v_row.clinic_id     := v_clinic;
  v_row.occurred_at   := clock_timestamp();
  v_row.actor_user_id := coalesce(p_actor, app_user_id());
  v_row.actor_roles   := nullif(current_setting('app.roles', true), '');
  v_row.action        := p_action;
  v_row.entity_type   := p_entity_type;
  v_row.entity_id     := p_entity_id;
  v_row.patient_id    := p_patient_id;
  v_row.access_basis  := p_access_basis;
  v_row.ip            := coalesce(p_ip, nullif(current_setting('app.ip', true), '')::inet);
  v_row.user_agent    := coalesce(p_user_agent, nullif(current_setting('app.user_agent', true), ''));
  v_row.request_id    := coalesce(p_request_id, nullif(current_setting('app.request_id', true), ''));
  v_row.details       := coalesce(p_details, '{}');
  SELECT hash INTO v_row.prev_hash FROM audit.audit_log
   WHERE clinic_id = v_clinic ORDER BY id DESC LIMIT 1;
  v_row.hash          := audit.row_digest(v_row);

  INSERT INTO audit.audit_log VALUES (v_row.*);
  RETURN v_row.id;
END;
$$;

-- Verifica la cadena. Devuelve NULL si está íntegra, o el primer id roto.
CREATE FUNCTION audit.verify_chain(p_clinic uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, audit, pg_temp AS
$$
DECLARE
  r audit.audit_log;
  v_prev bytea := NULL;
BEGIN
  FOR r IN SELECT * FROM audit.audit_log WHERE clinic_id = p_clinic ORDER BY id LOOP
    IF r.prev_hash IS DISTINCT FROM v_prev OR r.hash <> audit.row_digest(r) THEN
      RETURN r.id;
    END IF;
    v_prev := r.hash;
  END LOOP;
  RETURN NULL;
END;
$$;

-- Nadie (ni el dueño) modifica o borra la bitácora.
CREATE FUNCTION audit.forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'La bitácora de auditoría es de solo inserción'; END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON audit.audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_mutation();

-- Captura automática de escrituras (defensa en profundidad: aunque la API
-- olvide auditar, la base registra quién cambió qué columnas; sin valores).
CREATE FUNCTION audit.capture_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, audit, pg_temp AS
$$
DECLARE
  v_new jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_changed text[];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(k ORDER BY k) INTO v_changed
      FROM jsonb_object_keys(v_new) k
     WHERE v_new -> k IS DISTINCT FROM v_old -> k AND k NOT IN ('updated_at');
    IF v_changed IS NULL THEN RETURN NULL; END IF;
  END IF;
  PERFORM audit.write(
    'DB_' || TG_OP, TG_TABLE_NAME,
    coalesce(v_row ->> 'id', v_row ->> 'user_id'),
    CASE WHEN TG_TABLE_NAME = 'patients' THEN (v_row ->> 'id')::uuid
         ELSE (v_row ->> 'patient_id')::uuid END,
    NULL,
    CASE WHEN v_changed IS NULL THEN '{}'::jsonb
         ELSE jsonb_build_object('columns', v_changed) END,
    NULL, NULL, NULL,
    coalesce((v_row ->> 'clinic_id')::uuid, app_clinic_id())
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_users AFTER INSERT OR UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_user_roles AFTER INSERT OR UPDATE OR DELETE ON user_roles
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_professional_profiles AFTER INSERT OR UPDATE OR DELETE ON professional_profiles
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_patients AFTER INSERT OR UPDATE OR DELETE ON patients
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();
CREATE TRIGGER audit_care_assignments AFTER INSERT OR UPDATE OR DELETE ON care_assignments
  FOR EACH ROW EXECUTE FUNCTION audit.capture_change();

-- ---------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------
ALTER TABLE clinics               ENABLE ROW LEVEL SECURITY;
ALTER TABLE users                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_roles            ENABLE ROW LEVEL SECURITY;
ALTER TABLE professional_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE patients              ENABLE ROW LEVEL SECURITY;
ALTER TABLE care_assignments      ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.audit_log       ENABLE ROW LEVEL SECURITY;

-- Clínica: todos leen la propia; solo Dirección edita.
CREATE POLICY clinics_read ON clinics FOR SELECT USING (id = app_clinic_id());
CREATE POLICY clinics_write ON clinics FOR UPDATE
  USING (id = app_clinic_id() AND app_is('DIRECCION'));

-- Directorio del personal: visible para todo el personal de la clínica
-- (agenda, asignaciones). Solo Dirección crea o edita.
CREATE POLICY users_read ON users FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY users_insert ON users FOR INSERT
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));
CREATE POLICY users_update ON users FOR UPDATE
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id());

CREATE POLICY user_roles_read ON user_roles FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY user_roles_write ON user_roles FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));

CREATE POLICY profiles_read ON professional_profiles FOR SELECT USING (clinic_id = app_clinic_id());
CREATE POLICY profiles_write ON professional_profiles FOR ALL
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'))
  WITH CHECK (clinic_id = app_clinic_id() AND app_is('DIRECCION'));

-- Pacientes: Dirección y Recepción ven a todos (datos administrativos);
-- clínicos solo a los de su equipo tratante.
CREATE POLICY patients_read ON patients FOR SELECT USING (
  clinic_id = app_clinic_id() AND (
    app_is('DIRECCION') OR app_is('RECEPCION') OR app_is_care_team(id)
  )
);
CREATE POLICY patients_insert ON patients FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_is('RECEPCION'))
);
CREATE POLICY patients_update ON patients FOR UPDATE USING (
  clinic_id = app_clinic_id() AND (
    app_is('DIRECCION') OR app_is('RECEPCION') OR app_is_care_team(id)
  )
) WITH CHECK (clinic_id = app_clinic_id());

-- Asignaciones: Dirección/Recepción todas; clínicos ven las de sus pacientes
-- (para saber quién más es equipo tratante) y actualizan el status de la suya.
CREATE POLICY assignments_read ON care_assignments FOR SELECT USING (
  clinic_id = app_clinic_id() AND (
    app_is('DIRECCION') OR app_is('RECEPCION') OR app_is_care_team(patient_id)
  )
);
CREATE POLICY assignments_insert ON care_assignments FOR INSERT WITH CHECK (
  clinic_id = app_clinic_id() AND (app_is('DIRECCION') OR app_is('RECEPCION'))
);
CREATE POLICY assignments_update ON care_assignments FOR UPDATE USING (
  clinic_id = app_clinic_id() AND (
    app_is('DIRECCION') OR app_is('RECEPCION') OR professional_id = app_user_id()
  )
) WITH CHECK (clinic_id = app_clinic_id());

-- Bitácora: solo Dirección la consulta.
CREATE POLICY audit_read ON audit.audit_log FOR SELECT
  USING (clinic_id = app_clinic_id() AND app_is('DIRECCION'));

-- ---------------------------------------------------------------------
-- Permisos del rol de la aplicación (el rol lo crea el script de migración)
-- Sin DELETE en tablas de negocio: se archiva (archived_at).
-- ---------------------------------------------------------------------
GRANT USAGE ON SCHEMA public, auth, audit TO clinica_app;
GRANT SELECT, INSERT, UPDATE ON clinics, users, user_roles, professional_profiles,
  patients, care_assignments TO clinica_app;
GRANT DELETE ON user_roles TO clinica_app;   -- quitar un rol es legítimo (queda auditado)
GRANT SELECT, INSERT, UPDATE ON auth.credentials TO clinica_app;
GRANT SELECT, INSERT, UPDATE ON auth.sessions TO clinica_app;
GRANT SELECT ON audit.audit_log TO clinica_app;
GRANT EXECUTE ON FUNCTION audit.write, audit.verify_chain, auth.find_user_for_login TO clinica_app;
REVOKE EXECUTE ON FUNCTION audit.capture_change FROM PUBLIC;
