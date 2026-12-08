/**
 * Plantillas de notas clínicas, compartidas por la API (validación y huella) y la web (formularios).
 * Cambiar las claves de una plantilla rompe la verificación de las notas ya firmadas: solo se agregan campos nuevos.
 */
export interface NoteField { key: string; label: string; hint?: string; rows?: number }

export const SESSION_FIELDS: NoteField[] = [
  { key: 'temas', label: 'Temas y motivo de la sesión', hint: 'Lo que trajo el paciente y lo que se trabajó.' },
  { key: 'observaciones', label: 'Observaciones / examen mental', hint: 'Apariencia, afecto, pensamiento, juicio.' },
  { key: 'intervencion', label: 'Intervenciones', hint: 'Técnicas y abordaje utilizados.' },
  { key: 'plan', label: 'Acuerdos, tareas y plan', hint: 'Lo acordado para la siguiente sesión.' },
  { key: 'riesgo', label: 'Valoración de riesgo', hint: 'Ideación, conductas de riesgo, factores protectores.' },
];

/** Entrevista inicial psicológica, con enfoque contextual (TCC y terapias de tercera generación). */
export const PSYCH_INTAKE_FIELDS: NoteField[] = [
  { key: 'motivo', label: 'Motivo de consulta', hint: 'En palabras del paciente (o de quien lo trae, si es menor) y quién lo refiere.' },
  { key: 'problema_actual', label: 'Historia del problema actual', hint: 'Inicio, curso, frecuencia e intensidad; situaciones que lo desencadenan y lo mantienen.', rows: 5 },
  { key: 'analisis_funcional', label: 'Análisis funcional', hint: 'Antecedentes → conducta (pensamientos, emociones, sensaciones, acciones) → consecuencias a corto y largo plazo.', rows: 5 },
  { key: 'evitacion', label: 'Evitación experiencial y flexibilidad psicológica', hint: 'Qué evita sentir o pensar y cómo; fusión con pensamientos; costo en su vida.', rows: 4 },
  { key: 'valores', label: 'Valores y metas', hint: 'Qué le importa en las áreas de su vida; qué haría si el problema no estuviera.' },
  { key: 'historia_personal', label: 'Historia personal y del desarrollo', hint: 'Infancia, eventos significativos, trauma, escolaridad, pareja, sexualidad.', rows: 4 },
  { key: 'familia', label: 'Familia y red de apoyo', hint: 'Con quién vive, dinámica familiar, red de apoyo.' },
  { key: 'escolar_laboral', label: 'Situación escolar o laboral' },
  { key: 'salud', label: 'Salud física, medicación y consumo de sustancias' },
  { key: 'tratamientos_previos', label: 'Tratamientos psicológicos o psiquiátricos previos', hint: 'Enfoque, duración y qué le funcionó.' },
  { key: 'examen_mental', label: 'Observación clínica / examen mental', hint: 'Apariencia, actitud, afecto, lenguaje, pensamiento, orientación, juicio e introspección.', rows: 4 },
  { key: 'riesgo', label: 'Valoración de riesgo', hint: 'Ideación o intento suicida, autolesiones, violencia, factores de riesgo y protectores.' },
  { key: 'impresion', label: 'Impresión diagnóstica / formulación del caso', hint: 'Formulación del caso y, si aplica, código CIE-10/CIE-11 o DSM-5-TR.', rows: 4 },
  { key: 'plan', label: 'Plan de tratamiento', hint: 'Objetivos acordados, enfoque (ACT, DBT, TCC, etc.), frecuencia y pruebas a aplicar.', rows: 4 },
];

/** Entrevista inicial psiquiátrica: historia clínica con los apartados de la NOM-004-SSA3-2012. */
export const PSYCHIATRY_INTAKE_FIELDS: NoteField[] = [
  { key: 'motivo', label: 'Motivo de consulta', hint: 'En palabras del paciente y quién lo refiere.' },
  { key: 'padecimiento_actual', label: 'Padecimiento actual', hint: 'Inicio, evolución, síntomas, desencadenantes y estado actual.', rows: 5 },
  { key: 'antecedentes_psiquiatricos', label: 'Antecedentes psiquiátricos', hint: 'Diagnósticos, hospitalizaciones, intentos suicidas, fármacos previos con dosis, respuesta y efectos adversos.', rows: 4 },
  { key: 'heredofamiliares', label: 'Antecedentes heredofamiliares', hint: 'Enfermedad mental, suicidio, consumo y enfermedades médicas en la familia.' },
  { key: 'personales_patologicos', label: 'Antecedentes personales patológicos', hint: 'Enfermedades crónicas, cirugías, traumatismos craneales, convulsiones, alergias.' },
  { key: 'no_patologicos', label: 'Antecedentes personales no patológicos', hint: 'Desarrollo, escolaridad, ocupación, vivienda, sueño, alimentación, actividad física.' },
  { key: 'gineco_obstetricos', label: 'Antecedentes gineco-obstétricos', hint: 'Si aplica: FUM, embarazo o lactancia, anticoncepción.' },
  { key: 'sustancias', label: 'Consumo de sustancias', hint: 'Alcohol, tabaco, cannabis, estimulantes, otras: patrón, cantidad y último consumo.' },
  { key: 'medicamentos_actuales', label: 'Medicamentos actuales', hint: 'Incluye los recetados fuera de la clínica y suplementos.' },
  { key: 'exploracion_fisica', label: 'Signos vitales y exploración física', hint: 'TA, FC, FR, temperatura, peso, talla, IMC; hallazgos relevantes.' },
  { key: 'examen_mental', label: 'Examen mental', hint: 'Apariencia, conducta, psicomotricidad, lenguaje, afecto, pensamiento (curso y contenido), sensopercepción, cognición, juicio e introspección.', rows: 5 },
  { key: 'riesgo', label: 'Valoración de riesgo', hint: 'Suicida, heteroagresivo, de abandono de tratamiento; factores protectores.' },
  { key: 'impresion', label: 'Impresión diagnóstica', hint: 'Con código CIE-10/CIE-11 o DSM-5-TR y diagnósticos diferenciales.', rows: 3 },
  { key: 'plan', label: 'Plan de manejo', hint: 'Farmacológico, estudios de laboratorio o gabinete, psicoterapia, interconsultas y fecha de seguimiento.', rows: 4 },
];

export const NOTE_KINDS = ['PRIMERA_VEZ', 'SEGUIMIENTO', 'INTERCONSULTA', 'CRISIS', 'CIERRE', 'OTRA',
  'ENTREVISTA_PSICOLOGICA', 'ENTREVISTA_PSIQUIATRICA'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];

export const NOTE_KIND_LABEL: Record<NoteKind, string> = {
  PRIMERA_VEZ: 'Primera vez', SEGUIMIENTO: 'Seguimiento', INTERCONSULTA: 'Interconsulta', CRISIS: 'Intervención en crisis',
  CIERRE: 'Cierre / alta', OTRA: 'Otra', ENTREVISTA_PSICOLOGICA: 'Entrevista inicial psicológica',
  ENTREVISTA_PSIQUIATRICA: 'Entrevista inicial psiquiátrica',
};

/** Rol que puede redactar cada entrevista; las notas de sesión las escribe cualquier clínico. */
export const NOTE_KIND_ROLE: Partial<Record<NoteKind, 'PSICOLOGIA' | 'PSIQUIATRIA'>> = {
  ENTREVISTA_PSICOLOGICA: 'PSICOLOGIA', ENTREVISTA_PSIQUIATRICA: 'PSIQUIATRIA',
};

export function noteFields(kind: string): NoteField[] {
  if (kind === 'ENTREVISTA_PSICOLOGICA') return PSYCH_INTAKE_FIELDS;
  if (kind === 'ENTREVISTA_PSIQUIATRICA') return PSYCHIATRY_INTAKE_FIELDS;
  return SESSION_FIELDS;
}
