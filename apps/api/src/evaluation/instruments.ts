/**
 * Instrumentos de dominio público que el sistema califica solo.
 * Las pruebas con derechos de autor (BDI-II, MMPI, WAIS…) no se reproducen: se aplican
 * en su protocolo oficial y aquí se registra el resultado («Otra prueba») con el archivo.
 */

export interface Option { label: string; value: number }
export interface Item { text: string; options: Option[] }
export interface Band { max: number; label: string; tone: 'green' | 'blue' | 'amber' | 'red' }
export type Category = 'TAMIZAJE' | 'TCC' | 'TERCERA_GENERACION';
export interface Subscale { name: string; items: number[]; multiplier?: number; bands?: Band[] }
export interface Instrument {
  code: string;
  name: string;
  description: string;
  instructions: string;
  category: Category;
  population: string;
  items: Item[];
  /** Rango del puntaje total (o del promedio, si aggregate = PROMEDIO). */
  minScore?: number;
  maxScore: number;
  /** Bandas de interpretación del total. Sin bandas: no hay puntos de corte establecidos. */
  bands?: Band[];
  /** Puntaje alto = más malestar (por omisión) o más recursos (p. ej. autocompasión). */
  higherIsBetter?: boolean;
  aggregate?: 'SUMA' | 'PROMEDIO';
  /** false: solo se interpretan las subescalas (DASS-21). */
  hasTotal?: boolean;
  /** Reactivos que se califican al revés (numerados desde 1). */
  reverse?: number[];
  subscales?: Subscale[];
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
const TRUE_7: Option[] = [
  { label: 'Nunca es verdad', value: 1 }, { label: 'Muy rara vez es verdad', value: 2 }, { label: 'Rara vez es verdad', value: 3 },
  { label: 'A veces es verdad', value: 4 }, { label: 'Con frecuencia es verdad', value: 5 }, { label: 'Casi siempre es verdad', value: 6 },
  { label: 'Siempre es verdad', value: 7 },
];
const AUDIT_YES: Option[] = [
  { label: 'No', value: 0 }, { label: 'Sí, pero no en el último año', value: 2 }, { label: 'Sí, en el último año', value: 4 },
];

export const INSTRUMENTS: Record<string, Instrument> = {
  PHQ9: {
    code: 'PHQ9',
    category: 'TAMIZAJE',
    population: 'Adultos y adolescentes',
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
    category: 'TAMIZAJE',
    population: 'Adultos y adolescentes',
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
    category: 'TAMIZAJE',
    population: 'Adultos',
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

  // --- Terapias de tercera generación (uso libre, sin licencia) ----------------------
  AAQ2: {
    code: 'AAQ2',
    category: 'TERCERA_GENERACION',
    population: 'Adultos',
    name: 'AAQ-II · Cuestionario de aceptación y acción',
    description: 'Evitación experiencial e inflexibilidad psicológica (ACT). Útil al inicio y para medir el cambio del proceso terapéutico.',
    instructions: 'A continuación encontrará una lista de afirmaciones. Indique qué tan verdadera es cada una para usted.',
    items: [
      'Mis experiencias y recuerdos dolorosos hacen que me sea difícil vivir la vida que querría',
      'Tengo miedo de mis sentimientos',
      'Me preocupa no ser capaz de controlar mis preocupaciones y sentimientos',
      'Mis recuerdos dolorosos me impiden llevar una vida plena',
      'Mis emociones interfieren en cómo me gustaría que fuera mi vida',
      'Parece que la mayoría de la gente lleva su vida mejor que yo',
      'Mis preocupaciones obstaculizan mi superación',
    ].map((text) => ({ text, options: TRUE_7 })),
    minScore: 7,
    maxScore: 49,
    bands: [
      { max: 23, label: 'Por debajo del punto de corte', tone: 'green' },
      { max: 28, label: 'Zona de corte clínico', tone: 'amber' },
      { max: 49, label: 'Inflexibilidad psicológica elevada', tone: 'red' },
    ],
    reference: 'Bond et al. (2011); versión en español de Ruiz, Langer, Luciano, Cangas y Beltrán (2013). Punto de corte orientativo 24–28. Uso libre.',
  },
  CFQ7: {
    code: 'CFQ7',
    category: 'TERCERA_GENERACION',
    population: 'Adultos',
    name: 'CFQ · Cuestionario de fusión cognitiva',
    description: 'Grado en que la persona queda enredada en sus pensamientos (fusión cognitiva, ACT).',
    instructions: 'A continuación encontrará una lista de afirmaciones. Indique qué tan verdadera es cada una para usted.',
    items: [
      'Mis pensamientos me causan malestar o dolor emocional',
      'Me quedo tan atrapado(a) en mis pensamientos que soy incapaz de hacer las cosas que más quiero hacer',
      'Analizo las situaciones en exceso, hasta el punto de que no me ayuda',
      'Lucho con mis pensamientos',
      'Me enfado conmigo mismo(a) por tener ciertos pensamientos',
      'Tiendo a enredarme mucho en mis pensamientos',
      'Me cuesta mucho soltar los pensamientos que me perturban, aunque sepa que sería útil hacerlo',
    ].map((text) => ({ text, options: TRUE_7 })),
    minScore: 7,
    maxScore: 49,
    reference: 'Gillanders et al. (2014); versión en español de Romero-Moreno et al. (2014) y Ruiz et al. (2017). Sin puntos de corte: compare con la línea base del paciente. Uso libre.',
  },
  AFQY8: {
    code: 'AFQY8',
    category: 'TERCERA_GENERACION',
    population: 'Niños y adolescentes (9 a 17 años)',
    name: 'AFQ-Y8 · Evitación y fusión en jóvenes',
    description: 'Inflexibilidad psicológica (evitación experiencial y fusión cognitiva) en niños y adolescentes.',
    instructions: 'Lee cada frase y elige qué tan cierta es para ti. No hay respuestas buenas ni malas.',
    items: [
      'Mi vida no será buena hasta que me sienta feliz',
      'Mis pensamientos y sentimientos estropean mi vida',
      'Si me siento triste o tengo miedo, es que algo malo me pasa',
      'Las cosas malas que pienso de mí deben ser verdad',
      'No pruebo cosas nuevas si tengo miedo de equivocarme',
      'Tengo que deshacerme de mis preocupaciones y miedos para poder tener una buena vida',
      'Hago todo lo posible para no parecer tonto(a) delante de los demás',
      'Dejo de hacer cosas importantes para mí cuando me siento mal',
    ].map((text) => ({ text, options: [
      { label: 'Nada cierto', value: 0 }, { label: 'Un poco cierto', value: 1 }, { label: 'Bastante cierto', value: 2 },
      { label: 'Muy cierto', value: 3 }, { label: 'Totalmente cierto', value: 4 }] })),
    maxScore: 32,
    reference: 'Greco, Lambert y Baer (2008); versión en español de Valdivia-Salas et al. (2017). Sin puntos de corte: compare con la línea base. Uso libre.',
  },
  SCSSF: {
    code: 'SCSSF',
    category: 'TERCERA_GENERACION',
    population: 'Adultos y adolescentes',
    name: 'SCS-SF · Escala de autocompasión (forma breve)',
    description: 'Autocompasión: amabilidad con uno mismo, humanidad compartida y mindfulness frente a autojuicio, aislamiento y sobreidentificación (CFT, MSC).',
    instructions: 'Lea cada afirmación e indique con qué frecuencia se comporta de esa manera.',
    items: [
      'Cuando fallo en algo importante para mí, me consumen los sentimientos de ineptitud',
      'Trato de ser comprensivo(a) y paciente con los aspectos de mi personalidad que no me gustan',
      'Cuando pasa algo doloroso, trato de mantener una visión equilibrada de la situación',
      'Cuando me siento decaído(a), tiendo a pensar que la mayoría de la gente probablemente es más feliz que yo',
      'Trato de ver mis defectos como parte de la condición humana',
      'Cuando paso por un momento muy difícil, me doy el cuidado y la ternura que necesito',
      'Cuando algo me disgusta, trato de mantener mis emociones en equilibrio',
      'Cuando fallo en algo importante para mí, tiendo a sentirme solo(a) en mi fracaso',
      'Cuando me siento decaído(a), tiendo a obsesionarme y a fijarme en todo lo que va mal',
      'Cuando me siento inepto(a) de alguna manera, trato de recordarme que casi todas las personas comparten esos sentimientos',
      'Desapruebo y juzgo mis propios defectos e insuficiencias',
      'Soy intolerante e impaciente con los aspectos de mi personalidad que no me gustan',
    ].map((text) => ({ text, options: [
      { label: 'Casi nunca', value: 1 }, { label: 'Pocas veces', value: 2 }, { label: 'A veces', value: 3 },
      { label: 'Muchas veces', value: 4 }, { label: 'Casi siempre', value: 5 }] })),
    reverse: [1, 4, 8, 9, 11, 12],
    aggregate: 'PROMEDIO',
    higherIsBetter: true,
    minScore: 1,
    maxScore: 5,
    bands: [
      { max: 2.49, label: 'Autocompasión baja', tone: 'red' },
      { max: 3.5, label: 'Autocompasión moderada', tone: 'amber' },
      { max: 5, label: 'Autocompasión alta', tone: 'green' },
    ],
    subscales: [
      { name: 'Amabilidad con uno mismo', items: [2, 6] }, { name: 'Autojuicio (invertido)', items: [11, 12] },
      { name: 'Humanidad compartida', items: [5, 10] }, { name: 'Aislamiento (invertido)', items: [4, 8] },
      { name: 'Mindfulness', items: [3, 7] }, { name: 'Sobreidentificación (invertido)', items: [1, 9] },
    ],
    reference: 'Raes, Pommier, Neff y Van Gucht (2011); versión en español de García-Campayo et al. (2014). Puntaje = promedio de los 12 reactivos (1 a 5). Uso libre.',
  },

  // --- Terapia cognitivo-conductual (uso libre, sin licencia) ------------------------
  DASS21: {
    code: 'DASS21',
    category: 'TCC',
    population: 'Adultos y adolescentes',
    name: 'DASS-21 · Depresión, ansiedad y estrés',
    description: 'Tres subescalas de síntomas emocionales en la última semana. Útil para monitorear sesión a sesión.',
    instructions: 'Lea cada afirmación e indique cuánto le ha ocurrido durante la semana pasada. No hay respuestas buenas ni malas.',
    items: [
      'Me costó mucho relajarme',
      'Me di cuenta de que tenía la boca seca',
      'No podía sentir ningún sentimiento positivo',
      'Se me hizo difícil respirar',
      'Se me hizo difícil tomar la iniciativa para hacer cosas',
      'Reaccioné exageradamente en ciertas situaciones',
      'Sentí que mis manos temblaban',
      'Sentí que tenía muchos nervios',
      'Estaba preocupado(a) por situaciones en las que podía tener pánico o hacer el ridículo',
      'Sentí que no tenía nada por qué vivir',
      'Noté que me agitaba',
      'Se me hizo difícil relajarme',
      'Me sentí triste y deprimido(a)',
      'No toleré nada que no me permitiera continuar con lo que estaba haciendo',
      'Sentí que estaba al punto de entrar en pánico',
      'No me pude entusiasmar por nada',
      'Sentí que valía muy poco como persona',
      'Sentí que estaba muy irritable',
      'Sentí los latidos de mi corazón a pesar de no haber hecho ningún esfuerzo físico',
      'Tuve miedo sin razón',
      'Sentí que la vida no tenía ningún sentido',
    ].map((text) => ({ text, options: [
      { label: 'No me ocurrió', value: 0 }, { label: 'Me ocurrió un poco, o parte del tiempo', value: 1 },
      { label: 'Me ocurrió bastante, o buena parte del tiempo', value: 2 }, { label: 'Me ocurrió mucho, o la mayor parte del tiempo', value: 3 }] })),
    hasTotal: false,
    maxScore: 42,
    subscales: [
      { name: 'Depresión', items: [3, 5, 10, 13, 16, 17, 21], multiplier: 2, bands: [
        { max: 9, label: 'Normal', tone: 'green' }, { max: 13, label: 'Leve', tone: 'blue' }, { max: 20, label: 'Moderada', tone: 'amber' },
        { max: 27, label: 'Severa', tone: 'red' }, { max: 42, label: 'Extremadamente severa', tone: 'red' }] },
      { name: 'Ansiedad', items: [2, 4, 7, 9, 15, 19, 20], multiplier: 2, bands: [
        { max: 7, label: 'Normal', tone: 'green' }, { max: 9, label: 'Leve', tone: 'blue' }, { max: 14, label: 'Moderada', tone: 'amber' },
        { max: 19, label: 'Severa', tone: 'red' }, { max: 42, label: 'Extremadamente severa', tone: 'red' }] },
      { name: 'Estrés', items: [1, 6, 8, 11, 12, 14, 18], multiplier: 2, bands: [
        { max: 14, label: 'Normal', tone: 'green' }, { max: 18, label: 'Leve', tone: 'blue' }, { max: 25, label: 'Moderado', tone: 'amber' },
        { max: 33, label: 'Severo', tone: 'red' }, { max: 42, label: 'Extremadamente severo', tone: 'red' }] },
    ],
    reference: 'Lovibond y Lovibond (1995), dominio público; versión en español de Daza, Novy, Stanley y Averill (2002) y Bados, Solanas y Andrés (2005). Cada subescala se multiplica por 2.',
    flags: (a) => (a[9] >= 2 || a[20] >= 2 ? ['DESESPERANZA'] : []),
  },
  PSWQ: {
    code: 'PSWQ',
    category: 'TCC',
    population: 'Adultos y adolescentes',
    name: 'PSWQ · Cuestionario de preocupación de Penn State',
    description: 'Tendencia a la preocupación excesiva e incontrolable (rasgo central del trastorno de ansiedad generalizada).',
    instructions: 'Indique qué tan típica o característica de usted es cada afirmación.',
    items: [
      'Si no tengo tiempo para hacerlo todo, no me preocupo',
      'Mis preocupaciones me agobian',
      'No suelo preocuparme por las cosas',
      'Muchas situaciones me hacen preocuparme',
      'Sé que no debería preocuparme por las cosas, pero no puedo evitarlo',
      'Cuando estoy bajo presión, me preocupo mucho',
      'Siempre estoy preocupándome por algo',
      'Me resulta fácil dejar de lado los pensamientos que me preocupan',
      'En cuanto termino una tarea, empiezo a preocuparme por todo lo demás que tengo que hacer',
      'Nunca me preocupo por nada',
      'Cuando ya no puedo hacer nada más por un asunto, dejo de preocuparme por él',
      'He sido una persona preocupada toda mi vida',
      'Me doy cuenta de que he estado preocupándome por las cosas',
      'Una vez que empiezo a preocuparme, no puedo parar',
      'Me preocupo todo el tiempo',
      'Me preocupo por mis proyectos hasta que están terminados',
    ].map((text) => ({ text, options: [
      { label: 'Nada típico de mí', value: 1 }, { label: 'Poco típico', value: 2 }, { label: 'Algo típico', value: 3 },
      { label: 'Bastante típico', value: 4 }, { label: 'Muy típico de mí', value: 5 }] })),
    reverse: [1, 3, 8, 10, 11],
    minScore: 16,
    maxScore: 80,
    bands: [
      { max: 39, label: 'Preocupación baja', tone: 'green' },
      { max: 59, label: 'Preocupación moderada', tone: 'amber' },
      { max: 80, label: 'Preocupación alta', tone: 'red' },
    ],
    reference: 'Meyer, Miller, Metzger y Borkovec (1990); versión en español de Sandín, Chorot, Valiente y Lostao (2009). Bandas orientativas; en población clínica ≥45 sugiere TAG. Uso libre.',
  },
  WSAS: {
    code: 'WSAS',
    category: 'TCC',
    population: 'Adultos',
    name: 'WSAS · Escala de adaptación laboral y social',
    description: 'Cuánto interfiere el problema en el trabajo, el hogar, la vida social y las relaciones. Mide el impacto funcional del tratamiento.',
    instructions: 'Debido a mi problema, ¿cuánto se ve afectada mi capacidad en cada área? Si no trabaja por motivos ajenos al problema, marque 0 en el primer reactivo.',
    items: [
      'Mi capacidad para trabajar o estudiar',
      'El manejo de mi hogar (limpiar, ordenar, comprar, cocinar, cuidar la casa o a los hijos, pagar cuentas)',
      'Mis actividades sociales de tiempo libre (con otras personas: reuniones, salidas, visitas, citas)',
      'Mis actividades de tiempo libre en solitario (leer, hacer ejercicio, pasatiempos)',
      'Mi capacidad para formar y mantener relaciones cercanas, incluidas las personas con quienes vivo',
    ].map((text) => ({ text, options: [
      { label: '0 · Nada', value: 0 }, { label: '1', value: 1 }, { label: '2 · Ligeramente', value: 2 }, { label: '3', value: 3 },
      { label: '4 · Claramente', value: 4 }, { label: '5', value: 5 }, { label: '6 · Marcadamente', value: 6 }, { label: '7', value: 7 },
      { label: '8 · Gravemente', value: 8 }] })),
    maxScore: 40,
    bands: [
      { max: 9, label: 'Deterioro subclínico', tone: 'green' },
      { max: 20, label: 'Deterioro funcional significativo', tone: 'amber' },
      { max: 40, label: 'Deterioro moderadamente grave o mayor', tone: 'red' },
    ],
    reference: 'Mundt, Marks, Shear y Greist (2002). Uso libre.',
  },
  PCL5: {
    code: 'PCL5',
    category: 'TCC',
    population: 'Adultos',
    name: 'PCL-5 · Lista de síntomas de estrés postraumático',
    description: 'Síntomas de TEPT según el DSM-5 respecto de un evento estresante identificado. Tamizaje y monitoreo.',
    instructions: 'Piense en la experiencia muy estresante que identificó. En el último mes, ¿cuánto le ha molestado cada uno de estos problemas?',
    items: [
      'Recuerdos repetidos, perturbadores e indeseados de la experiencia estresante',
      'Sueños repetidos y perturbadores sobre la experiencia estresante',
      'Sentir o actuar de repente como si la experiencia estresante estuviera ocurriendo de nuevo (como si la reviviera)',
      'Sentirse muy alterado(a) cuando algo le recordó la experiencia estresante',
      'Tener reacciones físicas fuertes cuando algo le recordó la experiencia (latidos fuertes, dificultad para respirar, sudoración)',
      'Evitar recuerdos, pensamientos o sentimientos relacionados con la experiencia estresante',
      'Evitar cosas externas que le recuerdan la experiencia (personas, lugares, conversaciones, actividades, objetos o situaciones)',
      'Dificultad para recordar partes importantes de la experiencia estresante',
      'Creencias negativas fuertes sobre usted, los demás o el mundo (p. ej. «soy malo(a)», «no se puede confiar en nadie», «el mundo es peligroso»)',
      'Culparse a sí mismo(a) o a otra persona por la experiencia estresante o por lo que pasó después',
      'Sentimientos negativos fuertes como miedo, horror, enojo, culpa o vergüenza',
      'Pérdida de interés en actividades que antes disfrutaba',
      'Sentirse distante o desconectado(a) de otras personas',
      'Dificultad para experimentar sentimientos positivos (no poder sentir felicidad o cariño por personas cercanas)',
      'Conducta irritable, arranques de enojo o actuar de forma agresiva',
      'Correr demasiados riesgos o hacer cosas que podrían causarle daño',
      'Estar «superalerta», vigilante o en guardia',
      'Sentirse nervioso(a) o sobresaltarse con facilidad',
      'Dificultad para concentrarse',
      'Dificultad para conciliar o mantener el sueño',
    ].map((text) => ({ text, options: [
      { label: 'Nada', value: 0 }, { label: 'Un poco', value: 1 }, { label: 'Moderadamente', value: 2 },
      { label: 'Bastante', value: 3 }, { label: 'Extremadamente', value: 4 }] })),
    maxScore: 80,
    bands: [
      { max: 30, label: 'Por debajo del punto de corte', tone: 'green' },
      { max: 80, label: 'TEPT probable: confirmar con entrevista', tone: 'red' },
    ],
    subscales: [
      { name: 'Reexperimentación (B)', items: [1, 2, 3, 4, 5] }, { name: 'Evitación (C)', items: [6, 7] },
      { name: 'Cogniciones y ánimo negativos (D)', items: [8, 9, 10, 11, 12, 13, 14] }, { name: 'Activación y reactividad (E)', items: [15, 16, 17, 18, 19, 20] },
    ],
    reference: 'Weathers et al. (2013), Centro Nacional para el TEPT de EE. UU.: dominio público. Punto de corte orientativo 31–33.',
  },
};

export const FLAG_LABELS: Record<string, string> = {
  RIESGO_SUICIDA: 'Ideación suicida o de autolesión referida',
  DESESPERANZA: 'Desesperanza marcada (DASS-21, reactivos 10 o 21): valorar riesgo',
};

export interface Scored {
  total: number | null; severity: string | null; tone: Band['tone'] | null; flags: string[];
  subscales: { name: string; score: string; severity?: string; tone?: Band['tone'] }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const bandFor = (bands: Band[] | undefined, v: number) => bands?.find((b) => v <= b.max + 1e-9) ?? bands?.at(-1);
const TONE_RANK = { green: 0, blue: 1, amber: 2, red: 3 } as const;

/** Califica las respuestas (valor elegido por reactivo). Lanza un mensaje si no son válidas. */
export function score(inst: Instrument, answers: number[]): Scored {
  if (answers.length !== inst.items.length) throw new Error(`Se esperaban ${inst.items.length} respuestas`);
  answers.forEach((a, i) => {
    if (!inst.items[i].options.some((o) => o.value === a)) throw new Error(`Respuesta inválida en el reactivo ${i + 1}`);
  });
  // Reactivos inversos: el valor se refleja dentro del rango de sus opciones.
  const values = answers.map((a, i) => {
    if (!inst.reverse?.includes(i + 1)) return a;
    const opts = inst.items[i].options.map((o) => o.value);
    return Math.min(...opts) + Math.max(...opts) - a;
  });
  const sum = (idx: number[]) => idx.reduce((s, n) => s + values[n - 1], 0);
  const subscales = (inst.subscales ?? []).map((sc) => {
    const v = sum(sc.items) * (sc.multiplier ?? 1);
    const b = bandFor(sc.bands, v);
    return { name: sc.name, score: String(v), ...(b ? { severity: b.label, tone: b.tone } : {}) };
  });
  const flags = inst.flags?.(answers) ?? [];
  if (inst.hasTotal === false) {
    const worst = subscales.filter((s) => s.tone).sort((a, b) => TONE_RANK[b.tone!] - TONE_RANK[a.tone!])[0];
    return { total: null, severity: subscales.map((s) => `${s.name.slice(0, 1)}: ${s.severity}`).join(' · ').slice(0, 80) || null,
      tone: worst?.tone ?? null, flags, subscales };
  }
  const raw = values.reduce((s, v) => s + v, 0);
  const total = inst.aggregate === 'PROMEDIO' ? round2(raw / values.length) : raw;
  const band = bandFor(inst.bands, total);
  return { total, severity: band?.label ?? null, tone: band?.tone ?? null, flags, subscales };
}
