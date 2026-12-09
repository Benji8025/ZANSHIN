# Despliegue en producción

Guía para instalar el sistema en la nube gratuita de Oracle (ver [arquitectura.md §5](arquitectura.md)) con las medidas de seguridad de la Fase 6. Respaldos y recuperación: [operacion.md](operacion.md). Revisión de seguridad: [seguridad.md](seguridad.md).

```
Internet ──443/80──► Caddy (TLS, HSTS, tope 15 MB, bitácora sin tokens)
                       │ red «borde» (sin salida a internet)
             ┌─────────┴─────────┐
             ▼                   ▼
        web (Next)  /*      api (Nest)  /api/*  ──► internet (WhatsApp, Brevo, PAC)
                                 │ red «datos» (sin salida a internet)
                                 ▼
                           postgres 16 ◄── 127.0.0.1:5432 (solo respaldos del host)
```

| Contenedor | Qué hace | Endurecimiento |
|---|---|---|
| `caddy` | Certificados Let's Encrypt automáticos, redirección a HTTPS, cabeceras, reparto `/api` → api y lo demás → web | Único con puertos públicos; sin capacidades salvo abrir 80/443; disco de solo lectura |
| `web` | Next.js (salida *standalone*) | Usuario sin privilegios, disco de solo lectura, **sin salida a internet**, sin acceso a la base |
| `api` | NestJS | Usuario sin privilegios, disco de solo lectura, sin capacidades, `no-new-privileges`, límite de memoria y procesos; se conecta con el rol `clinica_app` (sin BYPASSRLS) |
| `migrate` | Aplica migraciones al arrancar y termina | La API no arranca si las migraciones fallan |
| `postgres` | Base de datos con *checksums* y SCRAM | Solo en red interna; el puerto se publica únicamente en `127.0.0.1` para los respaldos |

Archivos: `deploy/Dockerfile`, `deploy/docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/.env.prod.example`.

## 1. Cuenta de Oracle Cloud

1. Crear la cuenta con el correo institucional de Dirección (no uno personal) y región de origen **México Central (Querétaro)** o **México Noreste (Monterrey)**. La región de origen no se puede cambiar después.
2. **MFA obligatorio** en la cuenta (Identity → tu usuario → Multi-factor authentication) para todos los administradores.
3. **Alerta de presupuesto:** Billing → Budgets → presupuesto de **$1 USD** con aviso al 1 % a Dirección. Así cualquier cargo inesperado avisa de inmediato.
4. Recomendado: pasar la cuenta a **Pay As You Go** manteniendo solo recursos *Always Free*. No cuesta nada y Oracle deja de reclamar instancias «inactivas» (en cuentas gratuitas puede apagar una VM con menos de 20 % de CPU durante 7 días).
5. Crear un usuario administrador aparte para el día a día; la cuenta raíz solo para facturación.

## 2. Red y máquinas

- **VCN** con una subred pública. En la *Security List* (o un *Network Security Group*) abrir solo:

  | Puerto | Origen | Para qué |
  |---|---|---|
  | 22/tcp | la IP fija de la clínica o de quien administra | SSH |
  | 80/tcp, 443/tcp, 443/udp | 0.0.0.0/0 | Caddy (HTTP/3 incluido) |
  | 10000/udp | 0.0.0.0/0 | Solo en la VM de Jitsi (audio y video) |

- **VM 1 (sistema):** Ampere A1, 2 OCPU / 12 GB, Ubuntu 24.04, disco de arranque de 100 GB. Oracle cifra los volúmenes en reposo por omisión.
- **VM 2 (Jitsi):** Ampere A1, 2 OCPU / 12 GB, Ubuntu 24.04.
- **DNS:** un registro A `agenda.tu-clinica.mx` → IP pública de la VM 1 y `meet.tu-clinica.mx` → IP de la VM 2. Reservar las IP públicas (*Reserved Public IP*) para que no cambien.

Las VM Ampere son ARM64: las imágenes se compilan en la misma VM. **Probado el 08-12-2026 en ARM64 (emulado con QEMU):**
- las tres imágenes compilan;
- todo el stack corre en `aarch64` (Postgres y Caddy incluidos);
- argon2 crea la clínica y el usuario;
- el inicio de sesión con MFA, el cambio de contraseña y las 11 pantallas funcionan;
- `ops/security/check.sh` queda «todo en orden», redirección a HTTPS incluida;
- el respaldo cifrado y su prueba de restauración pasan.

En la VM real la compilación será más rápida que emulada; la memoria de intercambio que crea `preparar-vm.sh` evita que Next se quede sin RAM al compilar.

## 3. Endurecer cada VM

**Forma rápida:** `deploy/oracle/preparar-vm.sh` aplica todo este apartado (y en la VM 1 instala además las herramientas de respaldo, crea el usuario `clinica-backup` y 4 GB de memoria de intercambio). Cópialo a la VM y córrelo como el usuario `ubuntu`, que ya debe tener tu llave SSH:

```bash
scp deploy/oracle/preparar-vm.sh ubuntu@<ip>:
```
```bash
sudo bash preparar-vm.sh sistema
```

En la VM de Jitsi usa `jitsi` en lugar de `sistema`. Antes de cerrar la sesión, comprueba desde otra terminal que puedes entrar. Lo que hace el script, paso a paso, por si se prefiere a mano:

1. **Actualizar y activar actualizaciones automáticas de seguridad:**
   ```bash
   sudo apt update && sudo apt full-upgrade -y && sudo apt install -y unattended-upgrades fail2ban ufw
   ```
   ```bash
   sudo dpkg-reconfigure -plow unattended-upgrades
   ```
   En `/etc/apt/apt.conf.d/50unattended-upgrades` activa `Unattended-Upgrade::Automatic-Reboot "true";` con `Automatic-Reboot-Time "04:00";` (los contenedores vuelven solos: `restart: unless-stopped`).
2. **SSH solo con llave:** crea `/etc/ssh/sshd_config.d/10-clinica.conf`:
   ```
   PasswordAuthentication no
   KbdInteractiveAuthentication no
   PermitRootLogin no
   AllowUsers ubuntu
   MaxAuthTries 3
   X11Forwarding no
   ```
   ```bash
   sudo sshd -t && sudo systemctl reload ssh
   ```
   Antes de cerrar la sesión, comprueba en otra terminal que puedes entrar con tu llave.
3. **Firewall del sistema** (además de la Security List):
   ```bash
   sudo ufw default deny incoming && sudo ufw default allow outgoing
   ```
   ```bash
   sudo ufw limit 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw allow 443/udp
   ```
   ```bash
   sudo ufw enable
   ```
   En la VM de Jitsi agrega `sudo ufw allow 10000/udp`. Las imágenes Ubuntu de Oracle traen reglas propias en `/etc/iptables/rules.v4`: si el 443 no responde, revisa que ahí también esté permitido.
   Docker publica puertos por fuera de ufw; por eso el compose publica solo 80/443 y Postgres en `127.0.0.1`.
4. **fail2ban** para SSH: `sudo systemctl enable --now fail2ban` (la jaula `sshd` viene activa en Ubuntu).
5. **Hora en UTC** (la aplicación convierte a la hora de México): `sudo timedatectl set-timezone UTC`.
6. **Docker** desde el repositorio oficial (no el paquete `docker.io`), siguiendo docs.docker.com → Install Docker Engine on Ubuntu. No agregues usuarios al grupo `docker`: equivale a ser root.

## 4. Instalar el sistema (VM 1)

**Forma rápida (recomendada):** con el dominio ya apuntando a la IP del servidor, un solo comando hace todo este apartado y el §3: endurece el servidor, instala, crea la clínica y el usuario de Dirección, programa los respaldos (y corre el primero con su prueba de restauración) y muestra la **hoja para la caja fuerte** con la llave maestra y la llave de respaldos de Dirección, que no se guarda en el servidor.

```bash
sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/Benji8025/ZANSHIN/main/deploy/servidor/instalar.sh)"
```

Correrlo otra vez actualiza a la última versión sin tocar datos ni llaves. Lo que sigue es el mismo proceso a mano.

1. Código en `/opt/clinica` (propietario root):
   ```bash
   sudo git clone <url-del-repositorio> /opt/clinica
   ```
2. Secretos:
   ```bash
   sudo cp /opt/clinica/deploy/.env.prod.example /opt/clinica/deploy/.env.prod && sudo chmod 600 /opt/clinica/deploy/.env.prod
   ```
   Llena `DOMAIN`, `ACME_EMAIL`, y genera cada contraseña y la llave maestra con `openssl rand -base64 32`. **La `MASTER_KEY_V1` va también al papel de la caja fuerte** ([operacion.md §2](operacion.md)): sin ella, ni la base ni los respaldos se pueden leer.
3. Compilar y arrancar (la primera vez tarda varios minutos):
   ```bash
   cd /opt/clinica/deploy && sudo docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   ```
4. Comprobar que todo está sano (`migrate` debe aparecer como *Exited (0)*):
   ```bash
   sudo docker compose -f docker-compose.prod.yml --env-file .env.prod ps -a
   ```
5. Crear la clínica y el primer usuario de Dirección:
   ```bash
   sudo docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps migrate node scripts/seed.mjs --clinic "Nombre de la clínica" --email direccion@tu-clinica.mx --name "Nombre de quien dirige"
   ```
   Imprime una contraseña temporal; al entrar, el sistema obliga a configurar la verificación en dos pasos y a cambiarla.
6. Revisión automática de seguridad desde cualquier computadora:
   ```bash
   ops/security/check.sh https://agenda.tu-clinica.mx
   ```
   Debe terminar en «✔ todo en orden». La prueba de límite de intentos bloquea el inicio de sesión desde esa IP durante un minuto.
7. Respaldos: instala los temporizadores siguiendo [operacion.md §3](operacion.md). Con los contenedores:
   - `DATABASE_OWNER_URL=postgres://clinica_owner:<PG_OWNER_PASSWORD>@127.0.0.1:5432/clinica` en `/etc/clinica/backup.env`.
   - `PG_ADMIN_URL=postgres://clinica_owner:<PG_OWNER_PASSWORD>@127.0.0.1:5432/postgres` en `/etc/clinica/restore-test.env`.
   - En el host: `postgresql-client-16`, `age`, `rclone` y Node 22. Para la comprobación de descifrado, instala la única dependencia del script:
     ```bash
     cd /opt/clinica && sudo corepack pnpm install --prod --frozen-lockfile --filter @clinica/db
     ```
   - Prueba ambos servicios a mano antes de dejarlos programados (se probaron así contra el Postgres del compose).

## 5. Jitsi (VM 2)

1. Instala `docker-jitsi-meet` (última versión estable) en `/opt/jitsi` siguiendo su guía.
2. En su `.env`:
   ```
   PUBLIC_URL=https://meet.tu-clinica.mx
   ENABLE_LETSENCRYPT=1
   LETSENCRYPT_DOMAIN=meet.tu-clinica.mx
   LETSENCRYPT_EMAIL=sistemas@tu-clinica.mx
   ENABLE_AUTH=1
   AUTH_TYPE=jwt
   JWT_APP_ID=clinica
   JWT_APP_SECRET=<openssl rand -hex 32>
   ENABLE_GUESTS=0
   ENABLE_LOBBY=1
   ENABLE_RECORDING=0
   ENABLE_TRANSCRIPTIONS=0
   DISABLE_HTTPS=0
   ENABLE_HTTP_REDIRECT=1
   ```
   No instales Jibri: sin él no hay forma de grabar.
3. En `deploy/.env.prod` de la VM 1: `JITSI_DOMAIN=meet.tu-clinica.mx`, `JITSI_APP_ID=clinica` y `JITSI_APP_SECRET` con el mismo valor. El dominio queda fijo en la imagen web (cabeceras de cámara y micrófono), así que se aplica con `up -d --build`.
4. Endurece la VM 2 igual que la 1 (§3). Jitsi no guarda datos de pacientes: no necesita respaldos, solo su `.env`.

## 6. Actualizar

1. Respaldo manual antes de actualizar:
   ```bash
   sudo systemctl start clinica-backup.service
   ```
2. Traer el código y reconstruir; `migrate` corre antes que la API:
   ```bash
   cd /opt/clinica && sudo git pull && cd deploy && sudo docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   ```
3. Repetir `ops/security/check.sh` y entrar al sistema.
4. **Volver atrás:** las migraciones no se deshacen. Si una versión falla después de migrar, se corrige hacia adelante; si la base quedó mal, se restaura el respaldo del paso 1 ([operacion.md §4](operacion.md)). Para conservar la imagen anterior, etiqueta con `IMAGE_TAG` (por ejemplo, la fecha) en cada actualización.
5. Limpieza mensual de imágenes viejas: `sudo docker image prune -f`.

## 7. Vigilancia

- **Disponibilidad:** un monitor externo gratuito que consulte `https://agenda.tu-clinica.mx/api/health` cada 5 minutos y avise por correo.
- **Salud de contenedores:** `docker compose ps` muestra *healthy* o *unhealthy* (api y web tienen *healthcheck*).
- **Bitácoras:** `docker compose logs --since 1h api`. Caddy guarda las peticiones en JSON **sin** los tokens de `/confirmar`, `/sala`, `/verificar` y `/api/public`, sin cookies y con la IP recortada (/24). Docker rota cada bitácora a 5 × 10 MB.
- **Disco:** alerta si `/` pasa de 80 % (`df -h`); los respaldos locales se borran solos a los 14 días.
- **Certificados:** Caddy los renueva solo; si falla, lo dice en su bitácora 30 días antes del vencimiento.

## 8. Compilar detrás de un proxy con inspección TLS

Solo para entornos de desarrollo o redes corporativas que interceptan HTTPS: el Dockerfile acepta una CA extra como *secret* de compilación, que no queda en las imágenes finales.

```bash
docker build --network host --secret id=extra_ca,src=/ruta/ca.pem --build-arg HTTPS_PROXY=http://proxy:puerto -f deploy/Dockerfile --target api -t clinica-api .
```
