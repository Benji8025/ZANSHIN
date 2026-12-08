-- =====================================================================
-- 0003 · Expediente en solo lectura tras el alta o la baja (decisión D11)
-- Un profesional cuya asignación terminó en ALTA o BAJA conserva acceso
-- de LECTURA al paciente. No puede modificar nada; si el paciente regresa,
-- una nueva asignación le devuelve el acceso de edición.
-- =====================================================================

CREATE FUNCTION app_is_former_care_team(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM care_assignments
     WHERE patient_id = p_patient
       AND professional_id = app_user_id()
       AND clinic_id = app_clinic_id()
       AND ended_on IS NOT NULL
       AND status IN ('ALTA', 'BAJA')
  )
$$;

-- Lectura: equipo tratante actual o anterior (alta o baja). Escritura: solo actual.
CREATE FUNCTION app_can_read_patient(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$ SELECT app_is_care_team(p_patient) OR app_is_former_care_team(p_patient) $$;

DROP POLICY patients_read ON patients;
CREATE POLICY patients_read ON patients FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_can_read_patient(id)));

DROP POLICY assignments_read ON care_assignments;
CREATE POLICY assignments_read ON care_assignments FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_can_read_patient(patient_id)));

DROP POLICY guardians_read ON patient_guardians;
CREATE POLICY guardians_read ON patient_guardians FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_can_read_patient(patient_id)));

DROP POLICY status_history_read ON patient_status_history;
CREATE POLICY status_history_read ON patient_status_history FOR SELECT USING (
  clinic_id = app_clinic_id() AND (app_is_front_desk() OR app_can_read_patient(patient_id)));

-- Las políticas de escritura (patients_update, status_history_insert,
-- appointments_insert…) siguen usando app_is_care_team: el acceso tras
-- el alta es de solo lectura.
