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
- Se necesita un **PAC** con API (por ejemplo Facturapi, Facturama o SW Sapien). Se paga por folio o por paquete, sin servidor propio.
- **Emisor único: la clínica, persona moral (D10).** Hace falta su RFC, su régimen fiscal y su Certificado de Sello Digital (CSD) del SAT.
- **Pendiente con su contador:** el tratamiento de IVA de los servicios de psicología y psiquiatría prestados por una persona moral, y las claves de producto/servicio del SAT.

### Costo mensual estimado
| Concepto | Costo |
|---|---|
| Servidores, base de datos, Jitsi y respaldos | $0 (capa gratuita) |
| Dominio `.mx` o `.com.mx` | unos $25–40 MXN/mes (prorrateado anual) |
| Correo | $0 |
| WhatsApp automático | variable, por mensaje |
| CFDI | por folio, según el PAC |
| Pagos en línea | comisión por transacción |

## 4. Fases (actualizado)

| Fase | Contenido | Estado |
|---|---|---|
| 0 | Monorepo, esquema base, RLS, autenticación + MFA, sesiones, usuarios y roles, bitácora encadenada, pruebas | ✅ Hecha |
| 1 | Pacientes, tutores (menores), status global y por asignación, equipo tratante, agenda (horarios, bloqueos, citas sin empalmes), vistas por rol, recordatorios manuales | ✅ API y pantallas |
| 2 | Capa clínica compartida, notas con plantilla (firma y adendas), cifrado de notas, flujo de compartición (D4) | ✅ API y pantallas |
| 3 | Psiquiatría: recetas con folio y PDF, medicamentos activos, estudios médicos | |
| 4 | Pruebas psicométricas, evaluación psicológica, cartas de status y alta (D3), consentimientos con firma | |
| 5 | Cobros y caja, CFDI, videollamada Jitsi, recordatorios automáticos por WhatsApp y correo, tableros | |
| 6 | Despliegue endurecido, respaldos probados, pentest, derechos ARCO | |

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
