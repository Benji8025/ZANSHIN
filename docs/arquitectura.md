# Arquitectura y decisiones

Documento vivo. Cada decisión lleva fecha y motivo.

## 1. Decisiones de negocio (validadas el 08-12-2026)

| # | Tema | Decisión |
|---|---|---|
| D1 | Borrado | Las notas clínicas **firmadas no se borran** (NOM-004). Se corrigen con adendas. Dirección solo puede borrar datos administrativos sin valor clínico. Todo lo demás se archiva. La bitácora es inmutable. |
| D2 | Status | **Status global** del paciente (`patients.global_status`) + **status por asignación** (`care_assignments.status`, uno por profesional). |
| D3 | Cartas de status/alta | **Plantilla estándar**: solo se rellenan fechas y datos del paciente. El psicólogo o psiquiatra responsable **aprueba**; Recepción **solo imprime o envía el PDF** (no edita el texto). Estados: BORRADOR → APROBADA → ENTREGADA (o ANULADA). |
| D4 | Compartir notas detalladas | El **autor** de las notas **propone** compartirlas (con quién, qué alcance y por cuánto tiempo) → **Dirección aprueba o rechaza** → se **notifica al profesional** que recibe el acceso. Si otro profesional necesita notas, envía una solicitud al autor, y el autor la convierte en propuesta. Todo queda en la bitácora y expira solo. |
| D5 | Estudios y pruebas | Las pruebas psicométricas y los estudios médicos los ve **todo el equipo tratante** (capa compartida). |
| D6 | Menores | **Sí se atienden.** Los tutores firman consentimientos y contratos y **reciben los recordatorios**. Un paciente menor requiere al menos un tutor con contacto. |
| D7 | Escala | Una clínica, una sede. 12 psicólogos, 2 psiquiatras, 1 Dirección, 1 Recepción (16 usuarios). El esquema ya trae `clinic_id` para crecer a SaaS. |
| D8 | Presupuesto | Infraestructura **gratuita o casi gratuita** (ver §3). |
| D9 | Alcance | Se agregan **cobros, facturación CFDI 4.0 y videollamada** (5–6 llamadas simultáneas). |
| D10 | Facturación | Factura **solo la clínica**, con **un RFC de persona moral** (aún en trámite). El módulo CFDI se configura con un emisor único; el RFC y el certificado (CSD) se cargan cuando existan. |
| D11 | Acceso tras alta o baja | Cuando un paciente es **dado de alta o de baja**, su expediente queda en **solo lectura** para los profesionales que lo atendían. Un **alta global** cierra todas las asignaciones; si el paciente regresa, una nueva asignación devuelve el acceso de edición. |
| D12 | Honorarios | Se paga al profesional **por paciente atendido**: cada sesión tiene un **monto fijo** (precio del servicio) y el profesional recibe **un porcentaje que define Dirección**, con fecha de inicio. Las inasistencias no cuentan (ver §14). |
| D13 | Emisión de facturas | El sistema **compila los datos** y **Recepción emite el CFDI directamente en el portal del SAT**; después registra en el sistema el XML que entrega el SAT. El PAC queda como opción futura. |
| D14 | Figura fiscal | La clínica será **persona moral con fines de lucro**, régimen **601 General de Ley** (IVA 16 % por omisión; el contador indica qué servicios van exentos). El plazo de la factura global es el que fija el SAT. Un pago que ya va en la global **sí** se puede facturar después a nombre del paciente. |
| D15 | Inasistencias | **Se cobran**: la sesión más **50 % de multa** (cargo del 150 % del precio). Confirmado por Dirección. |
| D16 | Flujo de la cita y anticipo | Al terminar la sesión, **el profesional agenda la siguiente cita** («Agendar siguiente cita»). **Recepción cobra**, de preferencia con **tarjeta o transferencia**. **Al confirmar la cita se pide al paciente al menos el 50 %** como anticipo (ver §9). |

> ⚠️ **Por revisar con el contador:** los puntos marcados así en este documento y en la aplicación (marca violeta «Por revisar con el contador») siguen abiertos. La lista está en [pendientes.md](pendientes.md).

## 2. Stack

| Capa | Elección |
|---|---|
| Lenguaje | TypeScript en todo el proyecto |
| Monorepo | pnpm workspaces: `apps/api`, `apps/web` (Fase 1), `packages/permissions`, `db` |
| API | NestJS 11 + Fastify 5 |
| Base de datos | PostgreSQL 16 con Row-Level Security, migraciones SQL versionadas |
| Colas y tareas | **pg-boss** (cola sobre Postgres). Elimina Redis: un servicio menos que mantener y pagar. |
| Frontend | Next.js + Tailwind + shadcn/ui + FullCalendar |
| PDF | HTML → PDF con Chromium (Playwright) |
| Videollamada | **Jitsi Meet autoalojado** |
| Proxy y TLS | Caddy (certificados HTTPS automáticos y gratuitos) |

### Seguridad implementada en la Fase 0
- La API se conecta como `clinica_app`: **no es dueña de las tablas y no salta RLS**. En cada transacción fija `app.user_id`, `app.clinic_id` y `app.roles` con `SET LOCAL`.
- Tres capas de autorización:
  1. `PolicyGuard`: permisos por rol, definidos en `packages/permissions`.
  2. Servicios: reglas por recurso (paciente asignado, autor, concesión).
  3. **RLS en Postgres**: aunque la API tenga un error, la base no devuelve filas ajenas.
- Contraseñas con Argon2id. **MFA (TOTP) obligatoria** para todos, con protección contra reutilización de códigos. Bloqueo de 15 min tras 5 intentos fallidos.
- Sesiones del lado del servidor (solo se guarda el hash del token):
  - cookie `httpOnly` + `SameSite=Strict`;
  - expiran a los 20 min de inactividad y a las 12 h como máximo;
  - el token se rota al verificar MFA;
  - se revocan al cambiar contraseña, roles o al desactivar al usuario.
- Bitácora `audit.audit_log`:
  - solo inserción y encadenada por SHA-256;
  - un trigger impide modificarla;
  - `GET /audit/verify` detecta alteraciones;
  - los triggers registran **qué columnas** cambiaron, nunca los valores.
- Cifrado de campos con AES-256-GCM, con versión de llave y datos asociados (AAD) que ligan cada valor a su dueño.

## 3. Infraestructura de bajo costo

### Recomendación: Oracle Cloud "Always Free", región México (Querétaro o Monterrey)
La capa gratuita permanente incluye, al día de hoy (verificar al contratar):
- hasta 4 OCPU Ampere (ARM) y 24 GB de RAM, que se pueden repartir en 2 VM;
- 200 GB de disco;
- unos 10 TB de transferencia al mes;
- almacenamiento de objetos.

Ventaja adicional: los datos se quedan en México.

```
VM 1 (2 OCPU / 12 GB)                    VM 2 (2 OCPU / 12 GB)
┌────────────────────────────────┐       ┌──────────────────────────┐
│ Caddy (HTTPS)                  │       │ Jitsi Meet (Docker)      │
│ web (Next.js) · api (NestJS)   │       │ - salas por cita con JWT │
│ worker (pg-boss: recordatorios,│       │ - sala de espera (lobby) │
│   PDF, expiraciones)           │       │ - llamadas 1:1 en P2P    │
│ PostgreSQL 16                  │       └──────────────────────────┘
└──────────────┬─────────────────┘
               │ respaldo diario cifrado (pg_dump + age)
        Object Storage (Oracle)  +  copia externa (Backblaze B2, 10 GB gratis)
```

**Advertencias:**
- Oracle pide tarjeta al registrarse.
- En cuentas 100 % gratuitas puede reclamar instancias inactivas. Conviene pasar la cuenta a "Pay As You Go": se sigue pagando $0 mientras no se exceda la capa gratuita. Hay que poner una **alerta de presupuesto** de $1 USD.
- Alternativa de pago estable: un VPS de unos $5–12 USD/mes (Hetzner, DigitalOcean), aunque en general fuera de México.

### Videollamada (5–6 simultáneas)
- **Jitsi Meet autoalojado: $0.**
  - Las llamadas 1 a 1 van punto a punto entre terapeuta y paciente; el servidor solo interviene si la red lo impide. 6 llamadas simultáneas caben de sobra en 2 OCPU.
  - Cada cita genera una sala con nombre aleatorio y un token firmado: solo entra quien tiene el enlace de **esa** cita, y solo en su horario.
  - Hay sala de espera, y el profesional admite al paciente.
  - No se graba nada.
- Alternativas pagadas, por si no quieren administrar Jitsi: servicios administrados con capa gratuita por minutos. Con 14 profesionales es muy probable que esa capa no alcance.

### Mensajería
| Canal | Opción | Costo |
|---|---|---|
| WhatsApp (fase 1) | Enlace `wa.me` con el mensaje ya redactado; Recepción da clic y envía | $0 |
| WhatsApp (fase 5) | WhatsApp Business Cloud API con plantillas de "utilidad" (recordatorios) | Cobro por mensaje según la tarifa de Meta para México (verificar la vigente); son centavos de dólar |
| Correo | Brevo o Resend (capas gratuitas de 100–300 correos al día) | $0 |
| SMS | Solo si es indispensable (Twilio u otro) | De pago por mensaje |

### Cobros
- **Fase 1: registro interno de pagos** (efectivo, transferencia, terminal de terceros): $0.
  - Incluye saldo por paciente, anticipos, paquetes de sesiones y corte de caja.
- **Más adelante: pago en línea** con Mercado Pago o Stripe México (ligas de pago, tarjeta, OXXO, SPEI según el proveedor).
  - Sin renta mensual, solo comisión por transacción.
  - El sistema guarda solo referencias, **nunca datos de tarjeta**.

### Facturación CFDI 4.0
- **Decisión (D13): se emite en el portal gratuito del SAT** («Servicio de factura electrónica»), así que no hay costo por folio. El sistema prepara cada factura y guarda el XML que entrega el SAT.
- Si más adelante el volumen lo justifica, se puede pasar a un **PAC** con API (Facturama ya está integrado; se paga por folio) sin cambiar datos.
- **Emisor único: la clínica, persona moral (D10).** Hace falta su RFC, su régimen fiscal y su Certificado de Sello Digital (CSD) del SAT.
- ⚠️ **Pendiente con su contador:** el tratamiento de IVA de los servicios de psicología y psiquiatría prestados por una persona moral, y las claves de producto/servicio del SAT.

### Costo mensual estimado
| Concepto | Costo |
|---|---|
| Servidores, base de datos, Jitsi y respaldos | $0 (capa gratuita) |
| Dominio `.mx` o `.com.mx` | unos $25–40 MXN/mes (prorrateado anual) |
| Correo | $0 |
| WhatsApp automático | variable, por mensaje |
| CFDI | $0 en el portal del SAT (por folio solo si se usa un PAC) |
| Pagos en línea | comisión por transacción |

## 4. Fases (actualizado)

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Monorepo, esquema base, RLS, autenticación + MFA, sesiones, usuarios y roles, bitácora encadenada, pruebas | ✅ Hecha |
| 1 | Pacientes, tutores (menores), status global y por asignación, equipo tratante, agenda (horarios, bloqueos, citas sin empalmes), vistas por rol, recordatorios manuales | ✅ API y pantallas |
| 2 | Capa clínica compartida, notas con plantilla (firma y adendas), cifrado de notas, flujo de compartición (D4) | ✅ API y pantallas |
| 3 | Psiquiatría: recetas con folio, PDF y verificación por QR, medicamentos activos, estudios médicos con resultados y archivos cifrados | ✅ API y pantallas |
| 4 | Pruebas psicométricas, evaluación psicológica, cartas de status y alta (D3), consentimientos con firma | ✅ API y pantallas |
| 5 | Cobros y caja, CFDI, videollamada Jitsi, recordatorios automáticos por WhatsApp y correo, tableros | ✅ Hecha (5a cobros y caja · 5b videollamada · 5c recordatorios · 5d facturación · 5e tableros) |
| 6 | Despliegue endurecido, respaldos probados, pentest, derechos ARCO | ✅ Hecha (6a derechos ARCO · 6b respaldos, ver [operacion.md](operacion.md) · 6c despliegue y revisión de seguridad, ver [despliegue.md](despliegue.md) y [seguridad.md](seguridad.md)). Falta la prueba de penetración externa antes de abrir con pacientes reales |

## 5. Reglas de la agenda (Fase 1)
- **Sin empalmes**, garantizado por la base de datos: un profesional, un consultorio o un paciente no pueden tener dos citas vigentes a la misma hora. Las canceladas liberan el horario.
- **Bloques de 60 minutos, de hora en punto a hora en punto:** la disponibilidad ofrece 09:00, 10:00, 11:00…; la cita dura lo que el servicio (p. ej. 50 min) dentro de su bloque. Al arrastrar en el calendario, la cita encaja en la hora.
- **Horario laboral:** una cita fuera de la jornada o dentro de un bloqueo se rechaza (`FUERA_DE_HORARIO`), salvo que se fuerce con `allowOutsideSchedule`.
- Al **cambiar un horario** se cierra el anterior desde la fecha indicada; no se borra, para conservar el historial.
- **Reprogramar** una cita confirmada la regresa a "programada", para que se vuelva a confirmar.
- La **primera asistencia** cambia al paciente de "pendiente de primera vez" a "activo".
- Si Recepción agenda con un profesional que aún no atiende al paciente, **lo asigna automáticamente** al equipo tratante. Un profesional solo agenda a sus propios pacientes.
- Al dar **alta o baja** en una asignación, esta se cierra y el profesional conserva el expediente en **solo lectura** (D11).
  - La API marca cada paciente con `acceso: EDICION | SOLO_LECTURA`.
  - La bitácora registra esas consultas como `EQUIPO_TRATANTE_ANTERIOR`.
- El **alta global** (status del paciente = ALTA) cierra todas las asignaciones abiertas con alta. Un clínico solo puede darla si es el único que atiende al paciente; si no, la da Recepción.
- **Recordatorios** (D6): a un adulto se le escribe a él; a un menor, solo a sus tutores marcados como "recibe recordatorios". El mensaje lleva únicamente datos administrativos.
- **Datos administrativos vs. clínicos:** los clínicos solo pueden cambiar el **status** de sus pacientes. Un trigger en la base impide que modifiquen datos administrativos aunque la API tuviera un error.

## 6. Reglas de la capa clínica (Fase 2)
- **Dos niveles de información clínica:**
  - **Ficha clínica** (capa compartida, D5): motivo de consulta, padecimiento, antecedentes, alergias, medicación, plan, **nivel de riesgo** y **diagnósticos CIE**. La leen y editan el equipo tratante actual y Dirección. El equipo anterior la consulta en solo lectura (D11). Recepción no la ve nunca.
  - **Notas de sesión** (detalladas): con plantilla (temas, examen mental, intervenciones, plan, riesgo). Las ven solo su autor y Dirección. Dirección no ve borradores.
- **Firma (D1):** una nota nace como borrador, que el autor puede editar o descartar.
  - Al firmarla queda **inmutable**: la base de datos rechaza cualquier cambio o borrado, incluso hecho directamente en la base.
  - Se guarda una **huella SHA-256** del contenido firmado. Si la nota se altera, la pantalla avisa «no coincide con su firma».
  - Las correcciones se hacen con **adendas**: también firmadas, con fecha, hora y autor, y de solo inserción.
- **Compartir (D4):**
  - Un profesional del equipo **solicita** las notas de un colega, y el autor **propone** con qué alcance (todas o algunas notas) y por cuánto tiempo (máximo 180 días). El autor también puede proponer sin solicitud previa.
  - **Dirección aprueba o rechaza** la propuesta tal como está, sin modificarla.
  - Se **avisa** a quien recibe el acceso y al autor. El acceso **expira solo** y el autor o Dirección pueden revocarlo antes.
  - Solo se comparte con miembros del equipo tratante actual. Nunca se comparten borradores, y quien recibe acceso solo puede leer.
  - La base de datos impone las transiciones: nadie se aprueba a sí mismo ni cambia lo propuesto.
- **Bitácora:** cada lectura de ficha o nota queda registrada con su base de acceso: `AUTOR`, `DIRECCION`, `EQUIPO_TRATANTE`, `EQUIPO_TRATANTE_ANTERIOR` o `CONCESION:<id>`.
- **Tras el alta o la baja (D11):** el profesional conserva la lectura de sus notas y de la ficha, pero no escribe notas, adendas ni cambios en la ficha.
- **Cifrado:** la ficha, las notas y las adendas se guardan cifradas con AES-256-GCM, cada una ligada a su registro. Una copia de la base sin la llave maestra no revela su contenido. Los diagnósticos (código y descripción) quedan sin cifrar para poder hacer estadísticas en el futuro.
- **Avisos internos:** no llevan contenido clínico, solo quién, qué trámite y el enlace. Al abrir «Compartir notas» se marcan como leídos los que llevaban ahí.

## 7. Reglas de psiquiatría (Fase 3)
- **Quién hace qué:**
  - **Recetar y solicitar estudios:** solo psiquiatría, y solo con pacientes de su equipo tratante actual. Dirección no receta.
  - **Recetas:** las leen los psiquiatras que atienden o atendieron al paciente, y Dirección. Psicología no ve las recetas, pero sí la lista de **medicamentos activos** (capa compartida, D5).
  - **Estudios y resultados:** los ve todo el equipo tratante (D5). El resultado lo puede registrar cualquier profesional del equipo actual, porque el paciente lo lleva a quien le toque. Se avisa a quien lo solicitó.
  - **Recepción** no ve nada de esto.
- **Cédula obligatoria:** para emitir una receta o una solicitud de estudios, el médico debe tener su **cédula profesional** registrada en Usuarios. Si la tiene, también se imprimen la especialidad, la cédula de especialidad y la institución.
- **Folios** consecutivos por clínica, serie y año, por ejemplo `RX-2026-00001` y `EST-2026-00001`. Los genera la base de datos y un folio nunca se reutiliza.
- **Recetas inmutables:**
  - Al emitirse se guarda una **copia completa** (clínica, médico, paciente, medicamentos, indicaciones), cifrada y con **huella SHA-256**.
  - El PDF se genera siempre a partir de esa copia: reimprimir da el mismo documento aunque después cambien los datos de la clínica o del médico.
  - La base de datos rechaza cualquier cambio o borrado. Una receta solo se **cancela con motivo** (quien la emitió o Dirección), y conserva su folio. Su PDF lleva entonces el sello «CANCELADA».
- **Verificación por QR:** el PDF lleva un código QR que apunta a `/verificar/<código>` (24 caracteres aleatorios).
  - Esa página pública muestra solo lo que ya está impreso y no identifica al paciente: folio, fecha, médico, cédula, iniciales del paciente, clínica, si contiene psicotrópicos y si está vigente o cancelada.
  - La página no muestra medicamentos y tiene su propio límite de consultas.
- **Psicotrópicos:**
  - Cada medicamento se marca como no controlado, psicotrópico de los grupos II–III o del grupo IV, y el PDF imprime la leyenda que corresponde.
  - Los **estupefacientes (grupo I) no se emiten** en el sistema: requieren el recetario especial con código de barras de COFEPRIS.
  - Las leyendas son un apoyo y deben validarse con el responsable sanitario de la clínica.
- **La clínica nunca surte medicamentos:** no hay inventario ni dispensación. La receta y sus leyendas están dirigidas a la farmacia externa que surte.
- **Medicamentos activos:**
  - Se alimentan solos al emitir una receta, y una receta nueva del mismo fármaco **sustituye** el esquema anterior.
  - Psiquiatría registra también los medicamentos indicados **fuera de la clínica**.
  - Un registro no se edita: para cambiar la dosis se suspende y se registra el nuevo esquema, así queda el historial completo.
  - Si se cancela una receta, sus medicamentos se suspenden cuando cancela el psiquiatra. Si cancela Dirección, se avisa al psiquiatra y los medicamentos quedan marcados «Receta cancelada: revisar».
- **Estudios:**
  - Una solicitud puede agrupar varios estudios (p. ej. «BH, QS, perfil tiroideo») y lleva justificación clínica e indicación de ayuno.
  - No se edita: recibe un resultado o se cancela (solo quien la solicitó o Dirección, y nunca si ya tiene resultado).
  - El resumen del resultado se guarda cifrado. Los archivos (PDF, JPG o PNG, hasta 10 MB y 10 por estudio) se verifican por contenido, se guardan cifrados con su huella y son de solo inserción.
- **Tras el alta o la baja (D11):** el psiquiatra conserva la lectura de recetas y estudios, pero no emite, no solicita y no cambia medicamentos.
- **Bitácora:** queda registrado cada consulta, emisión, impresión y cancelación de recetas, cada impresión de solicitudes y cada descarga de archivos.

## 8. Evaluación y documentos (Fase 4)
- **Entrevistas iniciales:** son tipos de nota clínica con plantilla propia, así que siguen las mismas reglas de las notas: borrador privado, firma inmutable (D1), adendas y compartición con aprobación (D4).
  - **Psicológica** (la redacta psicología), con enfoque contextual: motivo, historia del problema, análisis funcional, evitación experiencial y flexibilidad, valores, historia personal, familia, salud, tratamientos previos, examen mental, riesgo, formulación y plan.
  - **Psiquiátrica** (la redacta psiquiatría), con los apartados de historia clínica de la NOM-004: padecimiento actual, antecedentes psiquiátricos, heredofamiliares, patológicos y no patológicos, gineco-obstétricos, sustancias, medicamentos, signos vitales, examen mental, riesgo, impresión diagnóstica y plan.
  - Las plantillas viven en `packages/permissions/src/notes.ts`. Se pueden agregar campos, pero no renombrar los existentes, porque cambiaría la huella de las notas ya firmadas.
- **Pruebas psicométricas:**
  - Catálogo de instrumentos **de uso libre, sin licencias**, que se aplican en pantalla y **se califican en el servidor** (con reactivos inversos, promedios y subescalas):
    - Tamizaje: PHQ-9, GAD-7, AUDIT.
    - Terapia cognitivo-conductual: DASS-21 (depresión, ansiedad y estrés por subescala), PSWQ (preocupación), WSAS (impacto funcional), PCL-5 (estrés postraumático, con sus cuatro grupos de síntomas).
    - Tercera generación: AAQ-II (inflexibilidad psicológica), CFQ-7 (fusión cognitiva), AFQ-Y8 (inflexibilidad en niños y adolescentes), SCS-SF (autocompasión, con seis subescalas).
  - Cada instrumento lleva su referencia y la versión en español en que se basa. **La redacción de los reactivos debe cotejarse con la publicación validada antes del uso clínico.** CFQ-7 y AFQ-Y8 no tienen puntos de corte: se comparan con la línea base del paciente.
  - Otros instrumentos libres (FFMQ, MAAS, DERS, VQ, CompACT…) se registran como «otra prueba» hasta que se agreguen al catálogo con su redacción verificada.
  - En el DASS-21, una respuesta de 2 o más en los reactivos 10 o 21 marca **desesperanza** y avisa al equipo tratante.
  - Las pruebas con derechos de autor (BDI-II, MMPI-2, WAIS…) **no se reproducen**. Se aplican en su protocolo oficial y aquí se registra el resultado («otra prueba»: puntaje, clasificación, subescalas, interpretación), con el protocolo escaneado adjunto.
  - Las registra psicología o psiquiatría del equipo tratante actual. Las ve todo el equipo tratante y Dirección (D5); Recepción no.
  - Si el reactivo 9 del PHQ-9 es mayor que 0, se marca **riesgo suicida** y se avisa a todo el equipo tratante. El aviso no lleva contenido clínico: solo invita a revisar.
  - Un resultado no se edita ni se borra: se **anula con motivo** (quien lo aplicó o Dirección) y deja de contar en la gráfica de evolución.
- **Informes de evaluación:**
  - Mientras es borrador solo lo ve su autor. Para firmarlo necesita resultados, conclusiones y la **cédula** del autor.
  - Al firmarse recibe folio `EVA-2026-00001`, se guarda una copia cifrada con huella SHA-256 y ya no cambia. El PDF siempre se genera de esa copia.
- **Cartas (D3):**
  - **Plantilla estándar** por tipo (constancia de asistencia, de tratamiento, carta de alta, otra) que edita Dirección. Se llena con **datos administrativos**: inicio de la atención, número de sesiones asistidas, última sesión, fecha de alta. Nunca con datos clínicos.
  - **Recepción** la solicita para cualquier profesional que atienda o haya atendido al paciente. Una constancia de asistencia (o cualquier carta cuya plantilla use sesiones) **no se puede solicitar** si no hay citas marcadas como «Asistió» con ese profesional. Un profesional solo pide las que él firmará.
  - **El profesional firmante** la revisa, puede corregir el texto y la **aprueba**. Si queda algún «[sin dato]», no se puede aprobar. Al aprobarla recibe folio `CAR-…`, huella y **código QR** de verificación pública (`/verificar/carta/<código>`, con las iniciales del paciente).
  - **Recepción** la imprime o envía y **registra la entrega**: medio y a quién.
  - Una carta aprobada no se modifica. La cancela el firmante o Dirección, y la verificación pública la muestra como cancelada.
  - Las cartas las ven Recepción, Dirección, quien la pidió y quien firma. El resto del equipo tratante no, porque pueden ir dirigidas a terceros.
- **Consentimientos informados (D6):**
  - Hay textos para tratamiento psicológico, tratamiento psiquiátrico, aviso de privacidad, teleconsulta y otro. Están **versionados**: un texto que ya se firmó nunca cambia, y editarlo crea la versión siguiente.
  - Si el texto cambia mientras alguien firma, la firma se rechaza y hay que volver a mostrarlo.
  - Firma el paciente o, **si es menor, un tutor autorizado** para firmar consentimientos. La base de datos también lo exige.
  - La **firma autógrafa** se dibuja en pantalla o tableta. Se guarda como PNG cifrado junto con el texto exacto firmado y una huella del conjunto, y el PDF lleva la firma y quién la recabó.
  - Se marcan como **pendientes** el aviso de privacidad y el consentimiento de cada disciplina que atiende hoy al paciente.
  - Los recaban Recepción, Dirección o el equipo tratante actual. **Revocar** (con motivo) es de Recepción y Dirección, y el documento firmado se conserva.
  - Los textos de ejemplo deben revisarse con el asesor legal de la clínica.

## 9. Cobros y caja (Fase 5a)

- **Quién:** solo Recepción y Dirección ven cuentas y cobran. Los clínicos no ven montos ni saldos; la base lo exige con RLS.
- **Cargos automáticos:**
  - Al marcar una cita como **«Asistió»**, la base crea el cargo de la sesión con el precio del servicio, sin importar quién la marque.
  - Si el status se corrige (por ejemplo a «No asistió»), el cargo automático se cancela con el motivo, y se aplica la regla del nuevo status.
  - **Inasistencia:** se cobra un porcentaje del precio configurable por Dirección, de 0 % (no se cobra, valor inicial) a 200 %. Con la decisión D15 se usa **150 %**: la sesión más 50 % de multa; el cargo dice «Inasistencia: <servicio> (sesión + 50 % de multa)».
  - **Servicio sin precio:** no se genera cargo y la cita aparece en «Asistencias sin cargo» para que Recepción la cobre a mano.
  - Cambiar el precio de un servicio no altera los cargos ya hechos.
- **Cargos manuales** con concepto libre (reposición de constancia, etc.). Un cargo no se edita ni se borra: solo admite **descuento con motivo**, que no se puede reducir, o **cancelación con motivo**.
- **Paquetes de sesiones:**
  - Se cobran completos al venderse.
  - Cada sesión a la que asiste el paciente se descuenta sola (queda como cargo con descuento total) hasta agotarlos o hasta su vigencia.
  - Pueden cubrir un servicio concreto o cualquiera de la disciplina.
  - Solo se cancela un paquete sin sesiones usadas, y se cancela junto con su cargo.
- **Pagos:**
  - Efectivo, transferencia, tarjeta de débito o crédito (terminal de terceros) u otro, con referencia o autorización y quién pagó (útil con menores).
  - Cada pago recibe folio `REC-AAAA-NNNNN` y un **recibo en PDF** con el importe en letra. El recibo aclara que **no es CFDI**.
  - La base aplica los pagos a los cargos más antiguos (FIFO). Lo que sobra queda como **saldo a favor** y se aplica solo al siguiente cargo.
  - Un pago no se edita: se **anula con motivo** y lo que cubría vuelve a quedar pendiente. El efectivo de una caja ya cortada no se anula; se corrige con un cargo o un descuento.
- **Caja:**
  - Una sola caja abierta por clínica, con fondo inicial. El efectivo solo se recibe con caja abierta; transferencias y tarjetas no la requieren.
  - El **corte** muestra lo cobrado en el turno por forma de pago y el efectivo esperado (fondo más efectivo). Se captura lo contado y, si hay diferencia, una explicación obligatoria.
  - Una caja cerrada ya no cambia.
- **Anticipo al confirmar (D16):**
  - Al confirmar una cita se pide al paciente **al menos el 50 %** del precio del servicio. Dirección cambia el porcentaje (0 = no se pide) y escribe los **datos para pagar** (CLABE, liga de pago) en Configuración → Servicios → Cobros.
  - No se pide si un **paquete vigente** cubre la sesión ni si el servicio no tiene precio.
  - En la agenda, Recepción ve en la cita «Anticipo (50 %): $pagado de $requerido» con **Registrar anticipo** (abre el pago ya ligado a la cita, con el monto faltante) y **Copiar mensaje para el paciente** (incluye los datos de pago). Los clínicos no ven montos: la función `appointment_deposit` solo responde a Recepción y Dirección.
  - El pago del anticipo es un pago normal con folio `REC-` ligado a la cita (`payments.appointment_id`); queda como saldo a favor y se aplica solo al cargo de la sesión cuando el paciente asiste.
  - Caja muestra **«Citas sin anticipo (7 días)»**.
  - La página pública del recordatorio, al confirmar, muestra el anticipo pendiente y los datos de pago.
  - **Si la cita no se realiza** (regla de Dirección):
    - **Cancela con tiempo** (sin cuota con al menos **8 horas** de aviso; configurable): el anticipo **se abona a la siguiente cita**. Si ya tiene otra cita, el pago se liga a ella; si no, queda en espera y se liga a la próxima que se agende (también la que crea el profesional con «Agendar siguiente cita»).
    - **Cancela tarde** (menos de 8 h): **solo se queda el anticipo** como multa (no se cobra el 150 % de una inasistencia): la base crea el cargo «Cancelación con menos de 8 h: se retiene el anticipo como multa» por lo pagado, y el anticipo lo salda. **Excepción: urgencia o emergencia**, a valoración de Recepción y Dirección, que marcan «abonar el anticipo a la siguiente cita» al cancelar (los clínicos no pueden; el historial de la cita lo registra). También aplica si canceló la clínica; después también se puede cancelar ese cargo con motivo y el anticipo vuelve a quedar en espera para la siguiente cita que se agende.
    - **No asiste:** se genera el cargo de inasistencia (150 %) y el anticipo, que es saldo a favor, se aplica a él; el paciente debe la diferencia.
    - Todo lo hace la base (triggers `deposit_on_cancel` y `deposit_on_new_appointment`); un pago solo cambia de cita por `move_deposits()`, y la bitácora registra el cambio.
    - El paciente ve la regla en la página del recordatorio y en el mensaje que copia Recepción; al cancelar desde el enlace se le dice si su anticipo se abona o se retiene.
- **Formas de pago:** el formulario propone **transferencia** primero y lista tarjeta antes que efectivo, por preferencia de la clínica.
- La bitácora registra cargos, descuentos, cancelaciones, paquetes, pagos (y a qué cita se ligó un anticipo), anulaciones, recibos impresos, aperturas y cortes, sin datos clínicos.
- Honorarios de los profesionales: ver §14.

## 10. Videollamada (Fase 5b)

- **Servidor:** Jitsi propio (docker-jitsi-meet) en el mismo servidor gratuito u otro, con **autenticación JWT** y sin Jibri, así que **no hay grabación** posible. Variables del servidor Jitsi:
  - `ENABLE_AUTH=1`, `AUTH_TYPE=jwt`, `JWT_APP_ID`, `JWT_APP_SECRET`
  - `ENABLE_LOBBY=1`, `ENABLE_GUESTS=0`
  - En la API y en el frontend: `JITSI_DOMAIN`, `JITSI_APP_ID` y `JITSI_APP_SECRET`. Sin ellas, la videollamada queda desactivada y la API responde 503.
- **Sala por cita:** solo las citas en línea vigentes tienen sala. El nombre es aleatorio, se crea la primera vez y nunca lleva datos del paciente.
- **Profesional:** solo el de la cita entra, como **moderador**, desde 30 minutos antes hasta 60 después del fin. Al entrar activa la **sala de espera**. La sala se abre en otra pestaña, a pantalla completa.
- **Paciente:**
  - Entra sin cuenta con un **enlace personal** (`/sala/<código>`) que genera Recepción o el profesional. El código solo se guarda como hash, y generar otro invalida el anterior.
  - Puede entrar desde 15 minutos antes hasta 30 después. Si llega antes ve la hora de apertura y la página se habilita sola.
  - Si la cita se cancela o se marca como inasistencia, el enlace deja de dar acceso.
  - Entra sin permisos de moderador, solo con su nombre de pila, y espera a que el profesional lo admita.
- **Tokens:** HS256 con vigencia hasta el fin de la ventana. Desactivan grabación, transmisión y transcripción.
- **Cámara y micrófono:** el navegador solo los concede a las páginas de sala y al dominio de Jitsi. En el resto del sistema siguen bloqueados.
- **Bitácora:** se registra cuando el profesional entra, cuando se genera un enlace y cuando el paciente entra (sin usuario).
- Enviar el enlace por WhatsApp o correo es parte de los recordatorios automáticos (5c).

## 11. Recordatorios automáticos (Fase 5c)

- **Quién lo activa:** Dirección, en Configuración → Mensajes, y elige cuántas horas antes salen (de 2 a 72; 24 por omisión). Viene desactivado.
- **Cómo corre:** un proceso dentro de la API revisa cada `REMINDER_INTERVAL_SECONDS` (300 por omisión). Con `REMINDER_WORKER=off` no corre; sirve para tener varias instancias y dejarlo en una sola, aunque `FOR UPDATE SKIP LOCKED` ya evita envíos dobles.
- **Usuario «Sistema (automático)»:** uno por clínica, sin contraseña ni acceso, con permisos de Recepción. Las confirmaciones y cancelaciones quedan a su nombre en el historial de la cita y en la bitácora. No aparece en Usuarios.
- **Qué se encola:**
  - Citas programadas o confirmadas que empiezan entre 30 minutos y N horas después.
  - Un mensaje por destinatario: el paciente adulto, o los tutores que reciben recordatorios si es menor.
  - Si Recepción mandó uno a mano en los últimos 3 días, no se repite.
  - El canal es el preferido del paciente (WhatsApp o correo); si no hay dato, el otro. SMS y llamada no se automatizan.
  - Sin celular ni correo válidos, el recordatorio queda **Falló** y Recepción recibe un aviso para llamar.
- **Reintentos:** si el proveedor falla, se reintenta a los 10 y 20 minutos; a la tercera queda **Falló** y se avisa a Recepción. Si la cita ya no está vigente al enviar, no se manda.
- **Enlace personal:** cada recordatorio lleva un código de un solo destinatario (`/confirmar/<código>`). En la base solo se guarda su hash y una copia cifrada para poder enviarlo; el texto guardado lleva un marcador, no el enlace.
  - El paciente o tutor ve la cita (sin datos clínicos ni el nombre completo) y puede **confirmar** o **avisar que no podrá asistir**. Cancelar libera el horario y avisa al profesional y a Recepción.
  - En citas en línea, el mismo código abre la sala de videollamada (`/sala/<código>`).
- **WhatsApp (Cloud API de Meta):**
  - Se necesita una cuenta de WhatsApp Business y una plantilla aprobada por Meta llamada `WHATSAPP_TEMPLATE` (por omisión `recordatorio_cita`, idioma `es_MX`), categoría «Utilidad».
  - Cuerpo con 7 parámetros, en este orden: destinatario, paciente, profesional, fecha, hora, modalidad, clínica. Ejemplo: «Hola {{1}}, te recordamos la cita de {{2}} con {{3}} el {{4}} a las {{5}} ({{6}}) en {{7}}.»
  - Botones: respuesta rápida «Confirmo» (carga `CONFIRMAR`), respuesta rápida «No podré asistir» (carga `CANCELAR`) y un botón de URL `https://<dominio>/confirmar/{{1}}`.
  - Webhook: `https://<api>/webhooks/whatsapp` con `WHATSAPP_VERIFY_TOKEN`; se valida la firma con `WHATSAPP_APP_SECRET`. Registra entregado y leído, y aplica los botones.
  - El texto que la clínica edita en Configuración se usa en el correo y en los envíos manuales; el de WhatsApp automático es el de la plantilla aprobada.
- **Correo:** Brevo (300 correos diarios gratis) con `BREVO_API_KEY`, `EMAIL_FROM` y `EMAIL_FROM_NAME`. El remitente debe estar verificado en Brevo.
- **Modo simulado:** con `MESSAGING_DRIVER=simulado` (por omisión) nada sale a internet; sirve para desarrollo y pruebas.
- **Para conectarlo:** lista de pasos y variables en [conexion-whatsapp.md](conexion-whatsapp.md). Queda en simulado hasta que la clínica tenga la cuenta de Meta.
- **Bitácora:** cambios de configuración y cada confirmación o cancelación desde el recordatorio.

## 12. Facturación CFDI 4.0 (Fase 5d, ajustada a D13 y D14)

- **Cómo se emite (modo `INVOICE_MODE=portal`, por omisión):**
  1. Recepción (o Dirección) pide la factura en el sistema: queda una **solicitud «Por emitir en el SAT»** con serie y folio internos, receptor, conceptos (clave SAT, unidad, descripción, valor unitario sin IVA, IVA), forma y método de pago, uso del CFDI y, si aplica, la información global o la relación 04. La solicitud **aparta sus pagos** para que no se facturen dos veces.
  2. En «Emitir en el SAT» se ven todos los datos con un botón para copiar cada uno y el enlace al portal. Recepción entra con la e.firma o contraseña de la persona moral y genera el CFDI.
  3. Recepción sube el **XML** que entrega el SAT (y, si quiere, su **PDF**). El sistema lo lee y lo compara con la solicitud: versión 4.0, tipo Ingreso, RFC del emisor, RFC del receptor, total (±1 centavo), serie y folio si los trae, periodo de la global y relación 04 con el folio fiscal que sustituye. Si algo no coincide, explica qué y no registra nada. El sello no se revalida: lo hizo el SAT al timbrar y se puede comprobar en verificacfdi.
  4. Registrada, queda **Vigente** con su folio fiscal y fechas del SAT; se descargan PDF y XML y se pueden enviar por correo (al registrar o después).
  - Una solicitud que no se emitió se **descarta** con motivo y libera sus pagos.
  - Las cancelaciones se hacen **en el portal** y aquí se **registran** (motivo y si quedó «en proceso» porque el receptor debe aceptarla; después se confirma con «Ya se canceló»).
- **Modo PAC (`INVOICE_MODE=pac`):** el flujo anterior, con timbrado inmediato (`PAC_DRIVER`). Queda para cuando el volumen lo justifique.
- **Qué se factura:** lo cobrado, como «pago en una sola exhibición» (PUE). No hay facturas a crédito (PPD) ni complementos de pago.
- **Factura a nombre del paciente:**
  - Recepción la timbra desde la cuenta del paciente, sobre un recibo de pago, con los datos fiscales que elija. Un paciente puede tener varios (él mismo, su madre o padre, una empresa).
  - Los conceptos son los cargos que cubrió ese pago, con la clave SAT y el IVA de cada servicio (o los de la clínica).
  - Se envían PDF y XML al correo de esos datos fiscales, si lo hay.
  - No se factura:
    - Un pago con saldo sin aplicar (anticipo): se factura cuando se use.
    - Un pago con forma «Otro»: no tiene clave válida en PUE.
    - Un pago que ya esté en otra factura a nombre de alguien (vigente o por emitir).
  - **Un pago que ya va en la global sí se factura** a nombre del paciente (D14). El sistema lo permite, avisa y marca la global con «Sustituir: lleva pagos ya facturados» (ver abajo).
- **Validaciones del receptor:** formato del RFC; régimen de persona física o moral según el RFC; uso del CFDI compatible con el régimen (D01 solo personas físicas, G03 empresas y algunos regímenes, S01 siempre); el RFC genérico no se acepta.
- **IVA:** los precios se capturan con IVA incluido; la base y el impuesto se separan sin perder centavos. Cada servicio puede ser «IVA 16 %» o «Exento». **El tratamiento correcto lo define el contador** (la exención del art. 15 fr. XIV de la LIVA depende de quién presta el servicio y de la forma jurídica de la clínica).
- **Factura global:** **Recepción o Dirección** la preparan al terminar el mes, a «PUBLICO EN GENERAL» (XAXX010101000, régimen 616, uso S01, C.P. de la clínica, periodicidad 04 mensual). Lleva un concepto por recibo (01010101, ACT, «Venta», con el folio del recibo como número de identificación) y la forma de pago del mayor importe. Una vigente por mes.
  - **Plazo:** el SAT pide emitirla dentro de las 24 horas siguientes al cierre del periodo (regla 2.7.1.21 de la RMF; ⚠️ **confirmarlo con el contador**, las reglas cambian cada año). El sistema calcula el límite (día 1 del mes siguiente, 23:59 hora de la clínica) y en Caja → Facturas muestra un aviso con la fecha; si ya venció, el aviso es rojo.
  - **Si después alguien pide factura de un pago incluido:** se le factura y la global se **sustituye**: «Sustituir global» prepara otra del mismo mes sin esos pagos, relacionada con la 04; ya emitida, la anterior se cancela con motivo 01. Si la global se quedara sin pagos, se cancela con motivo 02.
- **Corregir datos:** «Corregir» prepara una nueva con los mismos conceptos y la relación 04 (sustitución). Mientras la sustituta no esté emitida, la anterior sigue vigente con sus pagos; ya registrada la sustituta, la anterior aparece con «Cancélala en el SAT (motivo 01)» y no se puede cancelar antes. Si se descarta la sustituta, la anterior queda como estaba. (En modo PAC todo ocurre en un paso y, si la cancelación falla, aparece «Reintentar cancelación».)
- **Cancelar:** motivo 02 (errores sin relación) o 03 (no se llevó a cabo). Si el SAT exige la aceptación del receptor, queda «Cancelación pendiente» y se consulta después. Al cancelarse, sus pagos quedan libres; un pago facturado no se anula sin cancelar antes su factura (la base lo impide).
- **Inmutabilidad:** una solicitud solo cambia para registrarse (datos que llegan del SAT) o descartarse; una factura vigente y sus conceptos no se editan ni se borran; el PDF del SAT, una vez guardado, no se reemplaza; los datos fiscales usados no se editan, se archivan.
- **Avisos en Caja → Facturas:** global del mes anterior pendiente y su plazo, solicitudes por emitir, globales por sustituir y facturas sustituidas que falta cancelar.
- **PAC:**
  - `PAC_DRIVER=simulado` (por omisión): genera un XML con sello y timbre falsos, marcado «PRUEBA SIN VALIDEZ FISCAL».
  - `PAC_DRIVER=facturama`: API Web de Facturama (un emisor), con `FACTURAMA_USER`, `FACTURAMA_PASSWORD` y `PAC_SANDBOX=true|false`. El CSD de la clínica se carga en el portal del PAC, nunca en este sistema.
  - **Pendiente:** probar el driver de Facturama contra su sandbox antes de usarlo en producción, en especial el IVA exento y la cancelación.
  - El timbrado ocurre dentro de la transacción: si fallara la base justo después de timbrar, el CFDI existiría en el PAC sin registro aquí y habría que revisarlo en su portal.
- **Representación impresa:** si se subió el PDF del SAT, ese; si no, el sistema genera uno con el QR de verificación del SAT, folio fiscal, fecha de certificación e importe con letra.
- **Emisor (D14):** persona moral, régimen 601 General de Ley; IVA 16 % por omisión.
- ⚠️ **Por confirmar con el contador:** claves de producto SAT de cada servicio; qué servicios van exentos (art. 15 fr. XIV LIVA aplica a servicios profesionales de medicina prestados por personas físicas o sociedades civiles de profesionistas; en una S.A. o S. de R.L. normalmente causan IVA); periodicidad de la global (el sistema usa mensual); el plazo vigente de la global.

## 13. Tableros (Fase 5e)

- **Quién:** solo Dirección (`finance:reports`). Cada consulta queda en la bitácora.
- **Qué muestran (por mes, cortado en la zona horaria de la clínica):**
  - Cobrado, con su variación contra el mes anterior, y los cargos generados.
  - Por cobrar hoy, y la cartera por antigüedad del cargo (0–30, 31–60, 61–90, más de 90 días).
  - Qué parte de lo cobrado está facturada, a nombre de pacientes o en la global.
  - Sesiones atendidas; inasistencia, calculada como no asistió ÷ (asistió + no asistió); cancelaciones.
  - Pacientes atendidos y pacientes nuevos (primera sesión atendida en el mes).
  - Series de 12 meses: cobrado, y citas según cómo terminaron.
  - Cobrado por forma de pago.
  - Tabla por profesional: atendidas, inasistencias, cancelaciones, pacientes y cargos generados. Los honorarios están en su propia pantalla (§14).
- **Privacidad:** solo cifras agregadas; ningún nombre de paciente ni dato clínico.
- **Gráficas:** SVG propio, sin librerías.
  - Paleta categórica validada para daltonismo, en orden fijo: azul, naranja, aqua.
  - Tooltip al pasar el ratón o con el teclado.
  - Cada gráfica se puede ver como tabla.
  - Los textos van en tintas de texto, nunca en el color de la serie.

## 14. Honorarios (D12)

- **Regla:** se paga **por paciente atendido**. Cada profesional recibe el **porcentaje que define Dirección** sobre el **monto fijo de cada sesión** que atendió (cita marcada «Asistió»).
  - Base de una sesión = precio del servicio menos descuentos.
  - Una sesión cubierta por **paquete** vale el precio del paquete ÷ su número de sesiones (su cargo vale $0 porque el paquete se cobró al venderse).
  - **Inasistencias:** **no cuentan** (D12). Hay una casilla para incluirlas si algún día se acuerda otra cosa; entonces la multa formaría parte de la base.
  - Se calcula sobre lo **atendido** (devengado), aunque aún no se cobre. La columna «cobrado» es informativa; si la clínica prefiere pagar solo lo cobrado, se cambia la regla.
- **Porcentajes con vigencia:** cada cambio tiene fecha de inicio y no altera meses anteriores; con la misma fecha, se corrige. Un profesional sin porcentaje aparece con «sin %» y su honorario no se calcula.
- **Quién ve qué:**
  - Dirección (`fees:manage`): define porcentajes, ve a todos, exporta CSV para nómina.
  - Cada psicólogo o psiquiatra (`fees:read_own`): solo sus sesiones, su porcentaje y su CSV. Lo garantiza la base: la función `fee_lines` solo devuelve renglones propios salvo a Dirección.
  - Recepción no ve honorarios.
- **Bitácora:** cambios de porcentaje, de la casilla de inasistencias y cada exportación.

## 15. Derechos ARCO (Fase 6a)

- **Quién:** Recepción registra la solicitud (`arco:register`); Dirección la responde y la hace efectiva (`arco:resolve`). Los clínicos no ven las solicitudes. Todo queda en la bitácora y la solicitud no se modifica ni se borra (lo impide la base).
- **Registro:** paciente titular, derecho, quién solicita (titular, tutor o representante), identificación con que se acreditó, medio de llegada y de respuesta, descripción y fecha de recepción. Folio `ARCO-AAAA-NNNNN`. Dirección recibe un aviso.
- ⚠️ **Plazos** (LFPDPPP; confirmar con el asesor legal contra la ley vigente de 2025): responder en **20 días hábiles** desde la recepción; si procede, hacerla efectiva en **15 días hábiles** desde la respuesta. Los días hábiles excluyen fines de semana y los descansos obligatorios del art. 74 LFT; no conocen días inhábiles extraordinarios. La pantalla muestra los días que faltan y marca en rojo los vencidos.
- **Respuesta:** procedente, procedente en parte o improcedente, con el texto que se comunica al titular. Se da una vez.
- **Efectos al hacerla efectiva:**
  - **Acceso:** «Informe de datos personales» en PDF: identificación y contacto (con CURP descifrada), tutores, equipo tratante, citas, pagos, facturas, consentimientos, mensajes enviados, finalidades y transferencias. La información clínica se entrega como **resumen clínico** del profesional, en los términos de la NOM-004.
  - **Rectificación:** se corrige en el expediente y se anota qué cambió.
  - **Cancelación = bloqueo:** el expediente clínico debe conservarse al menos **5 años desde el último acto médico** (NOM-004-SSA3-2012), así que no se borra. Se cancelan sus citas próximas (el anticipo queda como saldo a favor), el paciente deja de verse para todos salvo Dirección, la base impide modificarlo y agendarle, no recibe mensajes y se registra la fecha a partir de la cual podrá suprimirse (`retain_until`).
  - **Plazo de conservación:** en Derechos ARCO, Dirección ve los expedientes bloqueados, hasta cuándo se conservan y un aviso cuando el plazo se cumple. La supresión no se hace desde el sistema hasta que el asesor legal defina el procedimiento (⚠️ [pendientes.md](pendientes.md) L3).
  - **Oposición:** se desactivan los mensajes automáticos del paciente (los recordatorios lo saltan). Una oposición a otro uso se atiende a mano y se anota.
