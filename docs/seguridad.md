# Revisión de seguridad (Fase 6c)

Revisión interna hecha el 08-12-2026 sobre la versión desplegada con `deploy/docker-compose.prod.yml` (Caddy + web + api + Postgres), probada en local con HTTPS.
**No sustituye una prueba de penetración externa**: antes de abrir el sistema con pacientes reales, conviene contratar una (ver §5).

## 1. Qué se revisó y cómo

| Área | Método | Resultado |
|---|---|---|
| Cabeceras HTTP, cookies, rutas sin sesión, CSRF por `Origin`, tope de tamaño, errores, límite de intentos | `ops/security/check.sh` contra el stack de producción | ✔ (ver §2) |
| Intentar saltar el límite de intentos con `X-Forwarded-For` falso | `check.sh` | ✔ Caddy reemplaza la cabecera; sigue en 429 |
| Escaneo automático de vulnerabilidades web | OWASP ZAP *baseline* | Ver §3 |
| Dependencias | `pnpm audit` (producción y desarrollo) | ✔ Sin vulnerabilidades conocidas tras los ajustes de §4 |
| Inyección SQL | Revisión de todas las consultas con interpolación | ✔ Siempre parámetros `$n`; lo único interpolado son nombres de columna constantes del código |
| XSS | Búsqueda de `dangerouslySetInnerHTML`, `innerHTML`, `eval` en el frontend | ✔ Ninguno; React escapa todo |
| Archivos subidos | Revisión de `common/files.ts` y descargas | ✔ Lista cerrada (PDF, PNG, JPEG) **y** verificación de *magic bytes*; nombre de archivo saneado en `Content-Disposition`; `nosniff` |
| Webhooks | Firma de WhatsApp | ✔ HMAC con `timingSafeEqual` sobre el cuerpo crudo |
| Enlaces públicos (confirmar, sala, verificar receta/carta) | Revisión de controladores | ✔ Códigos aleatorios de 20 a 64 caracteres validados por formato; en la base solo se guarda su hash; con límite de intentos |
| Autorización | Revisión de guardias | ✔ `SessionGuard` y `PolicyGuard` globales: toda ruta exige sesión y permiso salvo las marcadas `@Public()` (inicio de sesión, salud, webhooks y los enlaces públicos). RLS en Postgres como última capa |
| Aislamiento de contenedores | Pruebas dentro de los contenedores | ✔ Ver §2 |
| Bitácoras | Peticiones a `/confirmar/…` y `/api/public/…` | ✔ Caddy guarda `[oculto]` en lugar del token, sin cookies y con IP recortada |
| Respaldos | `backup.sh` y `restore-test.sh` contra el Postgres del compose | ✔ Restaura, valida la bitácora encadenada y descifra con la llave maestra |

Controles que ya existían desde la Fase 0 y se confirmaron: Argon2id; MFA TOTP obligatoria; bloqueo de 15 min tras 5 intentos; sesiones del lado del servidor (solo hash del token) que expiran por inactividad (20 min) y a las 12 h y se revocan al cambiar contraseña o roles; contraseñas de 12 caracteres o más; cifrado AES-256-GCM con AAD; bitácora encadenada; RLS.

## 2. Resultado de `ops/security/check.sh`

```
Cabeceras
  ✔ strict-transport-security: max-age=
  ✔ x-frame-options: DENY
  ✔ x-content-type-options: nosniff
  ✔ referrer-policy: no-referrer
  ✔ permissions-policy: camera=()
  ✔ content-security-policy: default-src 'self'
  ✔ sin Server ni X-Powered-By
  ✔ la API responde con Cache-Control: no-store
Rutas protegidas sin sesión → 401          (8 rutas)
Escritura desde otro origen → 403          ✔
Tope de tamaño                             ✔ cuerpo de 20 MB rechazado (413)
Errores sin detalles internos              ✔
Cookie de sesión                           ✔ HttpOnly · Secure · SameSite=Strict
Límite de intentos de inicio de sesión     ✔ 429 al intento 12, también con X-Forwarded-For inventado
```

La redirección de HTTP a HTTPS también se comprobó (308). Todo lo anterior se repitió con el stack completo compilado para **ARM64** (la arquitectura de las VM de Oracle), con el mismo resultado.

Aislamiento comprobado dentro de los contenedores:

- `web` no tiene salida a internet (`ENETUNREACH`) ni llega a Postgres.
- `api` sí llega a Postgres y a internet (WhatsApp, Brevo, PAC).
- Ambos corren como `node` (uid 1000) con el disco de solo lectura, sin capacidades y con `no-new-privileges`.

## 3. OWASP ZAP (escaneo pasivo *baseline*)

`zap-baseline.py` (araña de 2 min y reglas pasivas) contra `/login` en el stack de producción:

**0 fallas · 58 reglas aprobadas · 4 avisos**, todos revisados:

| Aviso de ZAP | Evaluación |
|---|---|
| *CSP: script-src / style-src unsafe-inline* | Aceptado: lo exige Next.js sin *nonces* (ver §5). La CSP sigue bloqueando scripts externos, envío de datos y marcos |
| *Big Redirect Detected* en `/` | Falso positivo: la redirección 307 a `/agenda` lleva el HTML genérico de Next, sin datos |
| *Re-examine Cache-control Directives* | Informativo: las páginas ya van con `no-store` (S7), que basta según RFC 9111; ZAP sugiere además `no-cache, must-revalidate` |
| *Modern Web Application* | Informativo: indica que el sitio usa JavaScript |

Para repetirlo:

```bash
docker run --rm -v "$PWD":/zap/wrk:rw zaproxy/zap-stable zap-baseline.py -t https://agenda.tu-clinica.mx/login -m 2 -r zap.html -I
```

ZAP *baseline* solo observa, no ataca. Un escaneo activo (`zap-full-scan.py`) se debe hacer contra un servidor de **prueba** con datos falsos, nunca contra producción.

## 4. Hallazgos y correcciones de esta fase

| # | Hallazgo | Riesgo | Corrección |
|---|---|---|---|
| S1 | Las páginas no enviaban **Content-Security-Policy** | Medio: un XSS futuro podría cargar scripts de otro dominio o enviar datos fuera | CSP en todas las páginas: solo recursos propios, `connect-src 'self'`, sin marcos ni formularios hacia fuera, `frame-ancestors 'none'`. Jitsi se permite **solo** en `/sala` y `/videollamada`. Probado en todas las pantallas sin violaciones |
| S2 | `postcss` 8.4.31 (dependencia de Next) con avisos GHSA altos | Bajo: solo procesa nuestro CSS al compilar | `overrides` en `pnpm-workspace.yaml` → `^8.5.23` |
| S3 | `vitest` 3 (solo pruebas) con avisos críticos de `tinypool` | Bajo: no llega a producción | Actualizado a vitest 4.1.12; 150/150 pruebas pasan |
| S4 | Variables vacías en el archivo de entorno (`JITSI_DOMAIN=`) impedían arrancar la API | Disponibilidad | Una variable vacía cuenta como no definida |
| S5 | Detrás de un proxy, el límite de intentos podría contar a todos como una sola IP, o aceptar una IP inventada | Medio | Caddy reenvía `/api` directo a la API y reemplaza `X-Forwarded-For`; la API solo es alcanzable desde la red interna. Comprobado con `check.sh` |
| S6 | Los tokens de los enlaces públicos podrían quedar en las bitácoras del servidor web | Medio: con el token se confirma o cancela una cita o se entra a la sala | Filtro en Caddy que los reemplaza por `[oculto]`; también se eliminan cookies y se recorta la IP |
| S7 | Las páginas de Next salían con `Cache-Control: s-maxage=31536000` y cabeceras `x-nextjs-*` | Bajo: son páginas genéricas sin datos, pero un proxy intermedio podía guardarlas; las cabeceras revelan la tecnología | Caddy pone `no-store` en las páginas y quita las cabeceras `x-nextjs-*`. Los estáticos con hash conservan su caché larga |
| S8 | La cookie de sesión no llevaba el prefijo `__Host-` | Bajo: un subdominio comprometido podría fijar o pisar la cookie | Con HTTPS se llama `__Host-clinica_sid`: el navegador exige Secure, Path=/ y sin Domain. Prueba e2e y revisión en `check.sh`. Cambiar el nombre cerró las sesiones una vez, antes del lanzamiento |

## 5. Riesgos aceptados y recomendaciones

- **`'unsafe-inline'` en `script-src`.** Next.js necesita scripts en línea para arrancar. Quitarlo exige *nonces* por petición, lo que hace dinámicas todas las páginas. La CSP actual igual bloquea scripts externos y la salida de datos. Revisar si Next ofrece una alternativa estática.
- **Postgres publicado en `127.0.0.1:5432`** para que los respaldos corran en el host. No es alcanzable desde fuera (ufw y la Security List no lo abren). Como efecto secundario, el contenedor de Postgres tiene salida a internet; no la usa.
- **Sin WAF.** El tráfico esperado es bajo. Caddy, el límite de intentos y el bloqueo de cuentas cubren la fuerza bruta. Si aparece tráfico abusivo, se puede poner Cloudflare (plan gratuito) delante.
- **Prueba de penetración externa** antes de abrir con pacientes reales. Que cubra:
  1. Saltar el RLS y la confidencialidad por capas (notas, concesiones, expediente bloqueado por ARCO).
  2. Los enlaces públicos.
  3. La subida de archivos.
  4. La sesión y la MFA.
  5. La videollamada (Jitsi con JWT y sala de espera).
- **Repetir esta revisión** (`check.sh`, `pnpm audit` y ZAP) en cada actualización mayor y al menos cada 6 meses.
