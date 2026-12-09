#!/bin/bash
# Instala el sistema en un servidor Ubuntu 24.04 (Oracle u otro) con un solo comando.
#   En el servidor, como el usuario ubuntu:
#     sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/Benji8025/ZANSHIN/main/deploy/servidor/instalar.sh)"
#
# Hace, en orden:
#   1. Pregunta el dominio, el nombre de la clínica y los datos de Dirección.
#   2. Comprueba que el dominio ya apunte a este servidor (sin eso no hay certificado HTTPS).
#   3. Endurece el servidor (deploy/oracle/preparar-vm.sh): SSH solo con llave, firewall, actualizaciones, Docker.
#   4. Descarga el sistema en /opt/clinica, genera contraseñas y llave maestra, y lo enciende.
#   5. Crea la clínica y el usuario de Dirección.
#   6. Programa respaldos cifrados diarios y la prueba semanal de restauración, y los corre una vez.
#   7. Muestra la HOJA PARA LA CAJA FUERTE (llave maestra y llave de respaldos de Dirección).
#
# Correrlo otra vez actualiza el sistema a la última versión sin tocar datos ni llaves.
set -euo pipefail

REPO_URL="https://github.com/Benji8025/ZANSHIN.git"
APP=/opt/clinica
ETC=/etc/clinica
ENV="$APP/deploy/.env.prod"

negritas() { printf '\n\033[1m== %s\033[0m\n' "$1"; }
verde() { printf '\033[32m%s\033[0m\n' "$1"; }
alto() { printf '\n\033[31m%s\033[0m\n\n' "$1" >&2; exit 1; }
pregunta() { local v=""; while [ -z "$v" ]; do printf '%s: ' "$1" > /dev/tty; read -r v < /dev/tty; done; printf '%s' "$v"; }
compose() { (cd "$APP/deploy" && docker compose -f docker-compose.prod.yml --env-file .env.prod "$@"); }

[ "$EUID" -eq 0 ] || alto "Córrelo con sudo (copia el comando completo, empieza con «sudo»)."
# shellcheck source=/dev/null
. /etc/os-release
[ "$ID" = ubuntu ] || alto "Este instalador es para Ubuntu (encontré: $ID)."

PRIMERA=1; [ -f "$ENV" ] && PRIMERA=0

if [ "$PRIMERA" = 1 ]; then
  negritas "1/7 · Datos de la clínica"
  DOMAIN="${DOMAIN:-$(pregunta 'Dominio del sistema (por ejemplo agenda.tu-clinica.mx)')}"
  DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]' | sed -e 's#^https\?://##' -e 's#/.*##')"
  CLINICA="${CLINICA:-$(pregunta 'Nombre de la clínica')}"
  NOMBRE="${NOMBRE:-$(pregunta 'Nombre completo de quien dirige')}"
  CORREO="${CORREO:-$(pregunta 'Correo de Dirección (será su usuario y recibe avisos del certificado)')}"
else
  negritas "1/7 · Ya instalado: actualizo a la última versión"
  DOMAIN="$(sed -n 's/^DOMAIN=//p' "$ENV")"
fi

negritas "2/7 · Revisando que $DOMAIN apunte a este servidor"
apt-get -qq update >/dev/null && apt-get -y -qq install curl ca-certificates git dnsutils >/dev/null
IP_PUBLICA="$(curl -4 -fsS --max-time 10 https://api.ipify.org || true)"
IP_DOMINIO="$(dig +short A "$DOMAIN" @1.1.1.1 | tail -1 || true)"
echo "IP de este servidor: ${IP_PUBLICA:-desconocida} · el dominio apunta a: ${IP_DOMINIO:-(nada todavía)}"
if [ "${SALTAR_DNS:-}" != 1 ] && { [ -z "$IP_PUBLICA" ] || [ "$IP_PUBLICA" != "$IP_DOMINIO" ]; }; then
  alto "El dominio todavía no apunta a este servidor.
En el panel donde compraste el dominio crea un registro:
    Tipo: A    Nombre: $(printf '%s' "$DOMAIN" | cut -d. -f1)    Valor: ${IP_PUBLICA:-<IP pública del servidor>}
Espera de 5 a 30 minutos y vuelve a correr este mismo comando."
fi
verde "El dominio apunta aquí."

negritas "3/7 · Descargando el sistema y endureciendo el servidor"
if [ -d "$APP/.git" ]; then git -C "$APP" pull -q --ff-only; else git clone -q "$REPO_URL" "$APP"; fi
verde "Código en $APP ($(git -C "$APP" log -1 --format='%h %s'))"
if [ "${SALTAR_PREPARAR:-}" != 1 ]; then bash "$APP/deploy/oracle/preparar-vm.sh" sistema; fi

negritas "4/7 · Encendiendo el sistema (la primera vez tarda de 10 a 25 minutos)"
if [ "$PRIMERA" = 1 ]; then
  umask 077
  sed -e "s#^DOMAIN=.*#DOMAIN=$DOMAIN#" \
      -e "s#^ACME_EMAIL=.*#ACME_EMAIL=$CORREO#" \
      -e "s#^PG_OWNER_PASSWORD=.*#PG_OWNER_PASSWORD=$(openssl rand -hex 24)#" \
      -e "s#^APP_DB_PASSWORD=.*#APP_DB_PASSWORD=$(openssl rand -hex 24)#" \
      -e "s#^MASTER_KEY_V1=.*#MASTER_KEY_V1=$(openssl rand -base64 32)#" \
      "$APP/deploy/.env.prod.example" > "$ENV"
  umask 022
fi
chmod 600 "$ENV"
if [ "${SIN_COMPILAR:-}" = 1 ]; then compose up -d --no-build; else compose up -d --build; fi
printf 'Esperando a que responda en https://%s' "$DOMAIN"
i=0
CURL_EXTRA=(); [ -n "${CURL_PRUEBA:-}" ] && CURL_EXTRA=("$CURL_PRUEBA")   # solo para pruebas locales (-k)
until curl -fs -o /dev/null --max-time 10 "${CURL_EXTRA[@]}" "https://$DOMAIN/api/health"; do
  i=$((i + 1)); [ "$i" -gt 60 ] && alto "No respondió. Revisa: cd $APP/deploy && sudo docker compose -f docker-compose.prod.yml --env-file .env.prod logs --tail 50"
  printf '.'; sleep 5
done
echo; verde "En línea: https://$DOMAIN"

negritas "5/7 · Clínica y usuario de Dirección"
CLAVE=""
if [ "$(compose exec -T postgres psql -U clinica_owner -d clinica -Atc 'SELECT count(*) FROM clinics')" = "0" ]; then
  SALIDA="$(compose run --rm --no-deps migrate node scripts/seed.mjs --clinic "$CLINICA" --email "$CORREO" --name "$NOMBRE" 2>/dev/null)"
  CLAVE="$(printf '%s\n' "$SALIDA" | sed -n 's/^Contraseña temporal.*: //p')"
  [ -n "$CLAVE" ] || alto "No se pudo crear el usuario: $SALIDA"
  verde "Clínica creada."
else
  verde "La clínica ya existía."
fi

negritas "6/7 · Respaldos cifrados"
PG_PW="$(sed -n 's/^PG_OWNER_PASSWORD=//p' "$ENV")"
MASTER="$(sed -n 's/^MASTER_KEY_V1=//p' "$ENV")"
# El usuario de respaldos debe poder entrar a leer las llaves; nadie más.
install -d -m 750 -o root -g clinica-backup "$ETC"
RCLONE_ANTES="$(sed -n 's/^RCLONE_REMOTE=//p' "$ETC/backup.env" 2>/dev/null || true)"   # se conserva si ya se configuró
LLAVE_DIRECCION=""
if [ ! -f "$ETC/backup-recipients.txt" ]; then
  age-keygen -o "$ETC/backup-servidor.key" 2>/dev/null
  chown clinica-backup:clinica-backup "$ETC/backup-servidor.key"; chmod 600 "$ETC/backup-servidor.key"
  # La llave de Dirección solo existe en memoria: va a la hoja de la caja fuerte, nunca al disco del servidor.
  LLAVE_DIRECCION="$(age-keygen 2>/dev/null)"
  { age-keygen -y "$ETC/backup-servidor.key"; printf '%s\n' "$LLAVE_DIRECCION" | age-keygen -y; } > "$ETC/backup-recipients.txt"
  chmod 644 "$ETC/backup-recipients.txt"
fi
umask 077
cat > "$ETC/backup.env" <<EOF
DATABASE_OWNER_URL=postgres://clinica_owner:$PG_PW@127.0.0.1:5432/clinica
AGE_RECIPIENTS_FILE=$ETC/backup-recipients.txt
BACKUP_DIR=/var/backups/clinica
BACKUP_KEEP_DAYS=14
RCLONE_REMOTE=$RCLONE_ANTES
ALERT_EMAIL=$(sed -n 's/^ACME_EMAIL=//p' "$ENV")
EOF
cat > "$ETC/restore-test.env" <<EOF
AGE_IDENTITY=$ETC/backup-servidor.key
PG_ADMIN_URL=postgres://clinica_owner:$PG_PW@127.0.0.1:5432/postgres
MASTER_KEY_V1=$MASTER
EOF
umask 022
(cd "$APP" && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm install -s --prod --frozen-lockfile --filter @clinica/db >/dev/null)
if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then
  cp "$APP"/ops/systemd/clinica-*.service "$APP"/ops/systemd/clinica-*.timer /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now clinica-backup.timer clinica-restore-test.timer >/dev/null
  if systemctl start clinica-backup.service && systemctl start clinica-restore-test.service; then
    verde "Primer respaldo creado y restaurado con éxito. Se repetirá cada noche; la prueba de restauración, cada domingo."
  else
    alto "El primer respaldo falló. Revisa: journalctl -u clinica-backup -u clinica-restore-test -n 40"
  fi
else
  echo "(sin systemd: los respaldos no se programaron)"
fi

negritas "7/7 · Listo"
if [ -n "$LLAVE_DIRECCION" ]; then
  cat <<EOF

  ╔══════════════════════════════════════════════════════════════════════╗
  ║  HOJA PARA LA CAJA FUERTE — imprímela o cópiala en un gestor de        ║
  ║  contraseñas. Sin estos dos datos, si se pierde el servidor, se        ║
  ║  pierden TODOS los expedientes. No se vuelven a mostrar.               ║
  ╚══════════════════════════════════════════════════════════════════════╝

  Sistema:  https://$DOMAIN
  Fecha:    $(date +%Y-%m-%d)

  1) Llave maestra (MASTER_KEY_V1):
     $MASTER

  2) Llave de respaldos de Dirección (age):
$(printf '%s\n' "$LLAVE_DIRECCION" | sed 's/^/     /')

EOF
  if [ -z "${NO_INTERACTIVO:-}" ]; then
    printf 'Cuando la hayas guardado escribe LISTO y pulsa Enter: ' > /dev/tty
    r=""; until [ "$r" = LISTO ] || [ "$r" = listo ]; do read -r r < /dev/tty; done
    clear 2>/dev/null || true
  fi
fi
cat <<EOF

  Sistema en línea:      https://$DOMAIN
EOF
if [ -n "$CLAVE" ]; then
  cat <<EOF
  Usuario de Dirección:  $CORREO
  Contraseña temporal:   $CLAVE

  Al entrar, el sistema pide configurar la verificación en dos pasos (app en el celular)
  y cambiar la contraseña. Después, desde «Usuarios», da de alta a Recepción y al equipo.
EOF
fi
cat <<EOF

  Para actualizar a una versión nueva, corre este mismo comando otra vez.
EOF
