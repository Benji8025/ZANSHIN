/**
 * Instrumentos de dominio público que el sistema califica solo.
 * Las pruebas con derechos de autor (BDI-II, MMPI, WAIS…) no se reproducen: se aplican
 * en su protocolo oficial y aquí se registra el resultado («Otra prueba») con el archivo.
 */

export interface Option { label: string; value: number }
export interface Item { text: string; options: Option[] }
export interface Band { max: number; label: string; tone: 'green' | 'blue' | 'amber' | 'red' }
export interface Instrument {
  code: string;
  name: string;
  description: string;
  instructions: string;
  items: Item[];
  maxScore: number;
  bands: Band[];
  reference: string;
  /** Señales que requieren atención inmediata (p. ej. ideación suicida). */
  flags?: (answers: number[]) => string[];
}

const FREQ_2W: Option[] = [
  { label: 'Ningún día', value: 0 }, { label: 'Varios días', value: 1 },
  { label: 'Más de la mitad de los días', value: 2 }, { label: 'Casi todos los días', value: 3 },
];
const AUDIT_FREQ: Option[] = [
  { label: 'Nunca', value: 0 }, { label: 'Menos de una vez al mes', value: 1 }, { label: 'Mensualmente', value: 2 },
  { label: 'Semanalmente', value: 3 }, { label: 'A diario o casi a diario', value: 4 },
];
const AUDIT_YES: Option[] = [
  { label: 'No', value: 0 }, { label: 'Sí, pero no en el último año', value: 2 }, { label: 'Sí, en el último año', value: 4 },
];

export const INSTRUMENTS: Record<string, Instrument> = {
  PHQ9: {
    code: 'PHQ9',
    name: 'PHQ-9 · Cuestionario de salud del paciente',
    description: 'Tamizaje y seguimiento de la severidad de síntomas depresivos.',
    instructions: 'Durante las últimas 2 semanas, ¿qué tan seguido ha tenido molestias debido a los siguientes problemas?',
    items: [
      'Poco interés o placer en hacer cosas',
      'Se ha sentido decaído(a), deprimido(a) o sin esperanzas',
      'Dificultad para quedarse o permanecer dormido(a), o ha dormido demasiado',
      'Se ha sentido cansado(a) o con poca energía',
      'Sin apetito o ha comido en exceso',
      'Se ha sentido mal con usted mismo(a), que es un fracaso o que ha quedado mal con usted o con su familia',
      'Dificultad para concentrarse en cosas como leer o ver la televisión',
      'Se ha movido o hablado tan lento que otras personas lo notaron, o lo contrario: muy inquieto(a) o agitado(a)',
      'Pensamientos de que estaría mejor muerto(a) o de lastimarse de alguna manera',
    ].map((text) => ({ text, options: FREQ_2W })),
    maxScore: 27,
    bands: [
      { max: 4, label: 'Mínima', tone: 'green' }, { max: 9, label: 'Leve', tone: 'blue' },
      { max: 14, label: 'Moderada', tone: 'amber' }, { max: 19, label: 'Moderadamente grave', tone: 'red' },
      { max: 27, label: 'Grave', tone: 'red' },
    ],
    reference: 'Kroenke, Spitzer y Williams (2001). Uso libre, sin permiso.',
    flags: (a) => (a[8] > 0 ? ['RIESGO_SUICIDA'] : []),
  },
  GAD7: {
    code: 'GAD7',
    name: 'GAD-7 · Trastorno de ansiedad generalizada',
    description: 'Tamizaje y seguimiento de la severidad de síntomas de ansiedad.',
    instructions: 'Durante las últimas 2 semanas, ¿qué tan seguido ha tenido molestias debido a los siguientes problemas?',
    items: [
      'Se ha sentido nervioso(a), ansioso(a) o con los nervios de punta',
      'No ha sido capaz de parar o controlar su preocupación',
      'Se ha preocupado demasiado por motivos diferentes',
      'Ha tenido dificultad para relajarse',
      'Se ha sentido tan inquieto(a) que no ha podido quedarse quieto(a)',
      'Se ha molestado o irritado fácilmente',
      'Ha tenido miedo de que algo terrible fuera a pasar',
    ].map((text) => ({ text, options: FREQ_2W })),
    maxScore: 21,
    bands: [
      { max: 4, label: 'Mínima', tone: 'green' }, { max: 9, label: 'Leve', tone: 'blue' },
      { max: 14, label: 'Moderada', tone: 'amber' }, { max: 21, label: 'Grave', tone: 'red' },
    ],
    reference: 'Spitzer, Kroenke, Williams y Löwe (2006). Uso libre, sin permiso.',
  },
  AUDIT: {
    code: 'AUDIT',
    name: 'AUDIT · Identificación de trastornos por consumo de alcohol',
    description: 'Tamizaje de consumo de riesgo, perjudicial y probable dependencia al alcohol (OMS).',
    instructions: 'Las preguntas se refieren al consumo de bebidas alcohólicas durante el último año.',
    items: [
      { text: '¿Con qué frecuencia consume alguna bebida alcohólica?', options: [
        { label: 'Nunca', value: 0 }, { label: 'Una o menos veces al mes', value: 1 }, { label: 'De 2 a 4 veces al mes', value: 2 },
        { label: 'De 2 a 3 veces a la semana', value: 3 }, { label: '4 o más veces a la semana', value: 4 }] },
      { text: '¿Cuántas bebidas alcohólicas suele tomar en un día de consumo normal?', options: [
        { label: '1 o 2', value: 0 }, { label: '3 o 4', value: 1 }, { label: '5 o 6', value: 2 }, { label: '7 a 9', value: 3 }, { label: '10 o más', value: 4 }] },
      { text: '¿Con qué frecuencia toma 6 o más bebidas alcohólicas en un solo día?', options: AUDIT_FREQ },
      { text: '¿Con qué frecuencia en el último año no pudo parar de beber una vez que había empezado?', options: AUDIT_FREQ },
      { text: '¿Con qué frecuencia en el último año no pudo hacer lo que se esperaba de usted porque había bebido?', options: AUDIT_FREQ },
      { text: '¿Con qué frecuencia en el último año necesitó beber en ayunas para recuperarse después de haber bebido mucho el día anterior?', options: AUDIT_FREQ },
      { text: '¿Con qué frecuencia en el último año tuvo remordimientos o sentimientos de culpa después de haber bebido?', options: AUDIT_FREQ },
      { text: '¿Con qué frecuencia en el último año no pudo recordar lo que sucedió la noche anterior porque había estado bebiendo?', options: AUDIT_FREQ },
      { text: '¿Usted o alguna otra persona ha resultado herido porque usted había bebido?', options: AUDIT_YES },
      { text: '¿Algún familiar, amigo, médico o profesional de la salud ha mostrado preocupación por su consumo o le ha sugerido que deje de beber?', options: AUDIT_YES },
    ],
    maxScore: 40,
    bands: [
      { max: 7, label: 'Riesgo bajo', tone: 'green' }, { max: 15, label: 'Consumo de riesgo', tone: 'amber' },
      { max: 19, label: 'Consumo perjudicial', tone: 'red' }, { max: 40, label: 'Probable dependencia', tone: 'red' },
    ],
    reference: 'Babor et al., Organización Mundial de la Salud (2001). Uso libre.',
  },
};

export const FLAG_LABELS: Record<string, string> = { RIESGO_SUICIDA: 'Ideación suicida o de autolesión referida' };

/** Califica las respuestas (valor elegido por reactivo). Lanza un mensaje si no son válidas. */
export function score(inst: Instrument, answers: number[]) {
  if (answers.length !== inst.items.length) throw new Error(`Se esperaban ${inst.items.length} respuestas`);
  answers.forEach((a, i) => {
    if (!inst.items[i].options.some((o) => o.value === a)) throw new Error(`Respuesta inválida en el reactivo ${i + 1}`);
  });
  const total = answers.reduce((s, a) => s + a, 0);
  const band = inst.bands.find((b) => total <= b.max)!;
  return { total, severity: band.label, flags: inst.flags?.(answers) ?? [] };
}
