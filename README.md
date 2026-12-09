# Clínica · Sistema de gestión para salud mental

Monorepo del sistema de gestión clínica: agenda, expediente con confidencialidad por capas, recetas, documentos legales, cobros y auditoría.
Arquitectura y decisiones: [`docs/arquitectura.md`](docs/arquitectura.md).

## Estructura

```
apps/api/              API NestJS + Fastify (autenticación, usuarios, pacientes, agenda, bitácora…)
apps/web/              Pantallas: Next.js + Tailwind (agenda, pacientes, recordatorios, usuarios, configuración, bitácora)
packages/permissions/  Matriz de permisos por rol (la usan la API y el frontend)
db/migrations/         Migraciones SQL (esquema, RLS, auditoría)
db/scripts/            migrate.mjs, seed.mjs
db/tests/              Pruebas de seguridad a nivel base de datos (RLS)
deploy/                Imágenes Docker, docker-compose de producción y Caddy (ver docs/despliegue.md)
ops/backup/, ops/systemd/  Respaldos cifrados y prueba de restauración (ver docs/operacion.md)
deploy/servidor/        instalar.sh: instala el sistema en un servidor Ubuntu con un solo comando (ver docs/despliegue.md §4)
deploy/mac/             probar-en-mac.sh: probar el sistema en una Mac con un solo comando (solo requiere Docker Desktop)
ops/security/check.sh  Revisión automática de cabeceras, cookies, rutas protegidas y límites (ver docs/seguridad.md)
```

## Arranque local

Requisitos: Node 22+, pnpm 10+ y Docker (o un PostgreSQL 16 local).

```bash
pnpm install
docker compose up -d db
cp .env.example .env        # y llena MASTER_KEY_V1 (ver comentario)
pnpm db:migrate
pnpm db:seed --clinic "Mi Clínica" --email director@miclinica.mx --name "Nombre Director"
pnpm build && pnpm --filter @clinica/api start          # API en :4000
API_URL=http://localhost:4000 pnpm --filter @clinica/web dev   # pantallas en :3000
```

Abre http://localhost:3000 y entra con el correo de Dirección y la contraseña temporal que imprimió el seed.
El sistema pide configurar la verificación en dos pasos (Google Authenticator, Microsoft Authenticator o Authy) y cambiar la contraseña.
Después, Dirección da de alta consultorios, servicios, usuarios y horarios en **Configuración** y **Usuarios**.

- La web reenvía `/api/*` a `API_URL`, así que navegador y API comparten origen y la cookie de sesión es `SameSite=Strict`.
- En la API, `WEB_ORIGIN` debe ser la URL de la web (por defecto `http://localhost:3000`).
- Las horas se muestran en la zona del navegador. La API calcula las fechas («hoy», «mañana», inicio y fin de asignaciones) con la zona horaria de la clínica (`clinics.timezone`, por defecto `America/Mexico_City`).
- En producción: `pnpm --filter @clinica/web build && pnpm --filter @clinica/web start`.

## Pruebas

```bash
TEST_PG_ADMIN_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test
```

Las pruebas crean y borran bases de datos temporales.

## Endpoints

| Método | Ruta | Quién |
|---|---|---|
| GET | `/health` | público |
| POST | `/auth/login`, `/auth/mfa/setup`, `/auth/mfa/activate`, `/auth/mfa/verify`, `/auth/password`, `/auth/logout` | usuario |
| GET | `/auth/me` (perfil, roles, permisos), `/auth/sessions` · DELETE `/auth/sessions/:id` | usuario |
| GET | `/staff` (directorio del personal) | todo el personal |
| GET/POST/PATCH | `/users`, `/users/:id` | Dirección |
| POST | `/users/:id/reset-password`, `/users/:id/reset-mfa`, `/users/:id/revoke-sessions` | Dirección |
| GET | `/audit` (filtros: `patientId`, `actorId`, `action`, `entityType`, `from`, `to`), `/audit/verify` | Dirección |
| GET/POST/PATCH | `/patients`, `/patients/:id` (búsqueda por nombre, teléfono o CURP; filtros por status y profesional) | Recepción y Dirección; los clínicos solo ven a sus pacientes |
| POST | `/patients/:id/status` · GET `/patients/:id/status-history` | Recepción, Dirección y el equipo tratante |
| POST | `/patients/:id/guardians` · PATCH/DELETE `/guardians/:id` | Recepción y Dirección |
| POST | `/patients/:id/assignments` · `/assignments/:id/status` | Recepción y Dirección; cada profesional cambia el status de su propia asignación |
| GET/POST/PATCH | `/rooms`, `/service-types` · GET/PUT `/message-templates` | todos leen; Dirección edita |
| GET/PUT | `/schedules`, `/schedules/:professionalId` · GET/POST/DELETE `/blocks` | Recepción y Dirección, o el propio profesional |
| GET/POST/PATCH | `/appointments`, `/appointments/:id`, `/appointments/:id/status`, `/appointments/:id/history` | Recepción y Dirección todas; cada profesional las suyas |
| POST | `/appointments/:id/status` con `keepDeposit: true` (cancelación tardía sin retener el anticipo) | Recepción y Dirección |
| GET | `/availability?professionalId&date&serviceTypeId` | Recepción y Dirección, o el propio profesional |
| GET | `/reminders/pending?date` · POST `/appointments/:id/reminders` · PATCH `/reminders/:id` | Recepción y Dirección |
| GET/PUT | `/patients/:id/clinical` (ficha clínica, riesgo y diagnósticos; `version` evita que dos ediciones se pisen) | equipo tratante y Dirección; tras alta o baja, solo lectura |
| POST | `/patients/:id/diagnoses` · PATCH `/diagnoses/:id` | equipo tratante y Dirección |
| GET/POST | `/patients/:id/notes` · GET/PATCH/DELETE `/notes/:id` · POST `/notes/:id/sign`, `/notes/:id/addenda` (`kind` ENTREVISTA_PSICOLOGICA / ENTREVISTA_PSIQUIATRICA usa la plantilla de entrevista inicial) | el autor escribe; leen el autor, Dirección (firmadas) y quien tenga acceso aprobado |
| GET | `/shares` · POST `/patients/:id/share-requests`, `/patients/:id/shares`, `/shares/:id/{propose,decline,revoke}` | Psicología y Psiquiatría |
| POST | `/shares/:id/approve`, `/shares/:id/reject` | Dirección |
| GET | `/notifications`, `/notifications/unread-count` · POST `/notifications/:id/read`, `/notifications/read-all?link=` | cada usuario, los suyos |
| GET/PUT | `/clinic` (datos que se imprimen en recetas y solicitudes) | todos leen; Dirección edita |
| GET/POST | `/patients/:id/prescriptions` · GET `/prescriptions/:id`, `/prescriptions/:id/pdf` | psiquiatría del equipo tratante emite; leen psiquiatría (actual o anterior) y Dirección |
| POST | `/prescriptions/:id/cancel` | quien la emitió o Dirección |
| GET | `/public/prescriptions/:code` (verificación del QR, sin sesión, sin datos del paciente) | público |
| GET/POST | `/patients/:id/medications` · POST `/medications/:id/end` | lee todo el equipo tratante; registra y suspende psiquiatría del equipo |
| GET/POST | `/patients/:id/studies` · GET `/studies/:id/pdf` · POST `/studies/:id/cancel` | solicita psiquiatría del equipo; leen el equipo tratante y Dirección; cancela quien lo solicitó o Dirección |
| POST | `/studies/:id/result`, `/studies/:id/files` (PDF/JPG/PNG en base64, máx. 10 MB) · GET `/study-files/:id` | cualquier profesional del equipo tratante actual |
| GET | `/psychometrics/instruments` (tamizaje, TCC y tercera generación: reactivos, inversos, subescalas y bandas) | equipo clínico y Dirección |
| GET/POST | `/patients/:id/psychometrics` (calificada por el sistema u «otra prueba» capturada) | leen el equipo tratante y Dirección; registra psicología o psiquiatría del equipo actual |
| POST | `/psychometrics/:id/void`, `/psychometrics/:id/files` · GET `/psychometric-files/:id` | anula quien la aplicó o Dirección; adjunta el equipo actual |
| GET/POST | `/patients/:id/reports` · GET/PATCH/DELETE `/reports/:id` · POST `/reports/:id/sign` · GET `/reports/:id/pdf` | el autor redacta y firma; firmados los leen el equipo tratante y Dirección |
| GET | `/letters?status=` (bandeja) · GET/POST `/patients/:id/letters` · GET/PATCH `/letters/:id` · GET `/letters/:id/pdf` | Recepción, Dirección, quien la solicitó y quien firma |
| POST | `/letters/:id/approve`, `/letters/:id/reject` | solo el profesional firmante |
| POST | `/letters/:id/deliver` · `/letters/:id/cancel` | entrega Recepción o Dirección; cancela quien la pidió (pendiente) o el firmante o Dirección (aprobada) |
| GET | `/public/letters/:code` (verificación del QR, sin sesión, iniciales del paciente) | público |
| GET/PUT | `/letter-templates`, `/letter-templates/:kind` | todos leen; Dirección edita |
| GET/POST | `/consent-templates?todas=1`, `/consent-templates/:kind` (cada cambio crea una versión nueva) | todos leen; Dirección crea versiones |
| GET | `/patients/:id/consents` (firmados, pendientes y tutores que pueden firmar) · GET `/consents/:id/pdf` | Recepción, Dirección y el equipo tratante |
| POST | `/patients/:id/consents/preview`, `/patients/:id/consents` (firma PNG en base64) | Recepción, Dirección y el equipo tratante actual |
| POST | `/consents/:id/revoke` | Recepción y Dirección |
| GET | `/patients/:id/account` (saldo, cargos con lo pagado, pagos, paquetes y asistencias sin cargo) | Recepción y Dirección |
| POST | `/patients/:id/charges` (concepto libre o `appointmentId` de una asistencia sin precio) · `/charges/:id/discount` · `/charges/:id/cancel` | Recepción y Dirección |
| POST | `/patients/:id/packages` · `/packages/:id/cancel` (solo sin sesiones usadas) | Recepción y Dirección |
| POST | `/patients/:id/payments` (folio `REC-`; `appointmentId` para un anticipo) · `/payments/:id/void` · GET `/payments/:id/receipt.pdf` | Recepción y Dirección |
| GET/POST | `/cash/current`, `/cash/open`, `/cash/close` (corte con conteo) · GET `/cash/sessions`, `/cash/sessions/:id` | Recepción y Dirección |
| GET | `/billing/pending` (pacientes con adeudo y asistencias sin cargo) | Recepción y Dirección |
| GET | `/billing/deposits-pending?days=7` (citas próximas con anticipo incompleto) | Recepción y Dirección |
| GET/PUT | `/billing/settings` (cuota por inasistencia, % de anticipo, datos de pago y aviso mínimo para cancelar) | leen Recepción y Dirección; edita Dirección |
| GET | `/appointments/:id/video` (sala y JWT de moderador; ventana de 30 min antes a 60 min después) | solo el profesional de la cita |
| POST | `/appointments/:id/video/guest-link` (enlace personal del paciente; generar otro invalida el anterior) | Recepción, Dirección o el profesional de la cita |
| GET | `/public/video/:code` (estado de la sala y JWT de invitado; 15 min antes a 30 min después) | público, con el enlace |
| GET | `/reminders/settings` (recordatorios automáticos: activo, horas antes, modo y canales del servidor) | Recepción y Dirección |
| PUT | `/reminders/settings` | Dirección |
| POST | `/reminders/run` (una vuelta del envío automático en ese momento) | Dirección |
| GET/POST | `/public/reminders/:token` (ver la cita y confirmar o cancelar desde el enlace del recordatorio) | público, con el enlace |
| GET/POST | `/webhooks/whatsapp` (verificación de Meta, estados de entrega y botones; exige firma `X-Hub-Signature-256`) | Meta |
| GET/PUT | `/invoicing/settings` (datos fiscales del emisor, series, clave SAT e IVA por omisión) | GET Recepción y Dirección; PUT Dirección |
| GET | `/patients/:id/invoicing` (datos fiscales, facturas y pagos facturables del paciente) | Recepción y Dirección |
| POST | `/patients/:id/tax-profiles`, `/tax-profiles/:id/archive` | Recepción y Dirección |
| POST | `/payments/:id/invoice` (prepara la solicitud —modo portal— o timbra —modo PAC— la factura de un pago ya aplicado a cargos; PUE) | Recepción y Dirección |
| GET | `/invoices?from&to` | Recepción y Dirección |
| GET/POST | `/invoices/global?year&month` (vista previa con plazo del SAT, y solicitud o timbrado de la factura global del mes) | Recepción y Dirección |
| GET | `/invoices/pending-work` (global pendiente y su plazo, solicitudes por emitir, globales por sustituir, sustituidas por cancelar) | Recepción y Dirección |
| GET | `/invoices/:id` (todo lo que se captura en el portal del SAT) | Recepción y Dirección |
| POST | `/invoices/:id/register` (sube el XML —y PDF opcional— que entregó el SAT; se compara con la solicitud), `/invoices/:id/discard` | Recepción y Dirección |
| POST | `/invoices/:id/cancel` (motivo 02 o 03; en modo portal registra lo hecho en el SAT), `/invoices/:id/replace` (sustitución 04; también la global), `/invoices/:id/refresh`, `/invoices/:id/email` | Recepción y Dirección |
| GET | `/invoices/:id/pdf`, `/invoices/:id/xml` | Recepción y Dirección |
| GET | `/reports/dashboard?month=AAAA-MM` (tableros: cobrado, cartera, facturado, citas, inasistencia, por profesional; solo cifras agregadas) | Dirección |
| GET/POST/DELETE | `/fees/rates` (porcentaje de honorarios por profesional, con fecha de inicio), PUT `/fees/settings` (¿cuentan las inasistencias?) | Dirección |
| GET | `/fees/report?month=AAAA-MM[&userId]`, `/fees/report.csv` (honorarios del mes) | Dirección (todos) y cada profesional (solo lo suyo) |
| GET/POST | `/arco` (solicitudes ARCO: abiertas o todas; registrar) · GET `/arco/:id` | Recepción y Dirección |
| POST | `/arco/:id/respond`, `/arco/:id/execute` (bloqueo en cancelación, sin mensajes en oposición) · GET `/arco/:id/access-report.pdf` · GET `/arco/retention` (expedientes bloqueados y su plazo de conservación) | Dirección |
