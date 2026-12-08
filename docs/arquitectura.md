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
- **Pendiente de definir con su contador:**
  1. ¿Factura la clínica (un RFC) o cada profesional (varios RFC emisores)?
  2. El régimen fiscal y el tratamiento de IVA de los servicios de psicología y psiquiatría.
  3. Las claves de producto/servicio del SAT.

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
| 1 | Pacientes, tutores (menores), status global y por asignación, equipo tratante, agenda (horarios, bloqueos, citas sin empalmes), vistas por rol, recordatorios manuales, **frontend** | Siguiente |
| 2 | Capa clínica compartida, notas con plantilla (firma y adendas), cifrado de notas, flujo de compartición (D4) | |
| 3 | Psiquiatría: recetas con folio y PDF, medicamentos activos, estudios médicos | |
| 4 | Pruebas psicométricas, evaluación psicológica, cartas de status y alta (D3), consentimientos con firma | |
| 5 | Cobros y caja, CFDI, videollamada Jitsi, recordatorios automáticos por WhatsApp y correo, tableros | |
| 6 | Despliegue endurecido, respaldos probados, pentest, derechos ARCO | |
