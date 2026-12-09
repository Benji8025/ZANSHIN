#!/bin/bash
# Prueba el sistema en una Mac sin saber programar.
#   Requisito: Docker Desktop instalado y abierto.
#   En la Terminal:
#     /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Benji8025/ZANSHIN/main/deploy/mac/probar-en-mac.sh)"
# Correrlo otra vez vuelve a encender el sistema (sin perder datos).
# Para apagarlo, el mismo comando con «detener» al final:
#     /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Benji8025/ZANSHIN/main/deploy/mac/probar-en-mac.sh)" - detener
#
# Compatible con el bash 3.2 que trae macOS.
set -eu

CARPETA="${ZANSHIN_DIR:-$HOME/Zanshin}"
REPO="https://github.com/Benji8025/ZANSHIN/archive/refs/heads/main.tar.gz"
ACCION="${1:-iniciar}"

verde() { printf '\033[32m%s\033[0m\n' "$1"; }
negritas() { printf '\n\033[1m%s\033[0m\n' "$1"; }
alto() { printf '\n\033[31m%s\033[0m\n\n' "$1"; exit 1; }

compose() { (cd "$CARPETA/deploy" && docker compose -p zanshin -f docker-compose.prod.yml --env-file .env.prod "$@"); }

negritas "1/5 · Revisando Docker"
if ! command -v docker >/dev/null 2>&1; then
  alto "No encuentro Docker. Instala Docker Desktop (docker.com → Download for Mac), ábrelo y vuelve a correr este comando."
fi
if ! docker info >/dev/null 2>&1; then
  open -a Docker 2>/dev/null || true
  printf 'Abriendo Docker Desktop'
  i=0
  until docker info >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -gt 60 ] && alto "Docker Desktop no terminó de abrir. Ábrelo a mano, espera a que diga «Running» y vuelve a correr el comando."
    printf '.'; sleep 3
  done
  echo
fi
verde "Docker listo."

if [ "$ACCION" = "detener" ]; then
  [ -f "$CARPETA/deploy/.env.prod" ] || alto "No hay nada que apagar."
  compose stop
  verde "Sistema apagado. Tus datos se conservan; para encenderlo, corre el comando de nuevo sin «detener»."
  exit 0
fi

negritas "2/5 · Descargando el sistema"
if [ -f "$CARPETA/deploy/.env.prod" ]; then
  echo "Ya estaba descargado en $CARPETA; actualizo el código y conservo tus llaves y datos."
  cp "$CARPETA/deploy/.env.prod" "/tmp/zanshin-env.$$"
fi
mkdir -p "$CARPETA"
curl -fsSL "$REPO" | tar -xz -C "$CARPETA" --strip-components 1
if [ -f "/tmp/zanshin-env.$$" ]; then mv "/tmp/zanshin-env.$$" "$CARPETA/deploy/.env.prod"; fi
verde "Código en $CARPETA"

negritas "3/5 · Llaves y contraseñas"
ENV="$CARPETA/deploy/.env.prod"
if [ ! -f "$ENV" ]; then
  umask 077
  {
    echo "# Generado por probar-en-mac.sh. Contiene las llaves del sistema: no lo compartas."
    echo "DOMAIN=localhost"
    echo "ACME_EMAIL=prueba@localhost.mx"
    echo "PG_OWNER_PASSWORD=$(openssl rand -hex 24)"
    echo "APP_DB_PASSWORD=$(openssl rand -hex 24)"
    echo "MASTER_KEY_V1=$(openssl rand -base64 32)"
    echo "MESSAGING_DRIVER=simulado"
    echo "INVOICE_MODE=portal"
  } > "$ENV"
  umask 022
  verde "Llaves nuevas guardadas en $ENV"
else
  verde "Uso las llaves que ya tenías."
fi

negritas "4/5 · Encendiendo (la primera vez tarda de 5 a 15 minutos)"
if [ "${SIN_COMPILAR:-}" = "1" ]; then compose up -d --no-build; else compose up -d --build; fi
printf 'Esperando a que responda'
i=0
until curl -skf -o /dev/null https://localhost/login && curl -skf -o /dev/null https://localhost/api/health; do
  i=$((i + 1)); [ "$i" -gt 100 ] && alto "El sistema no respondió. Revisa Docker Desktop → Containers → zanshin."
  printf '.'; sleep 3
done
echo
verde "Sistema encendido."

negritas "5/5 · Tu usuario de Dirección"
CLINICAS="$(compose exec -T postgres psql -U clinica_owner -d clinica -Atc 'SELECT count(*) FROM clinics')"
if [ "$CLINICAS" = "0" ]; then
  CORREO="${CORREO:-}"; NOMBRE="${NOMBRE:-}"; CLINICA="${CLINICA:-}"
  [ -n "$CLINICA" ] || { printf 'Nombre de la clínica: '; read -r CLINICA < /dev/tty; }
  [ -n "$NOMBRE" ] || { printf 'Tu nombre completo: '; read -r NOMBRE < /dev/tty; }
  [ -n "$CORREO" ] || { printf 'Tu correo (será tu usuario): '; read -r CORREO < /dev/tty; }
  SALIDA="$(compose run --rm --no-deps migrate node scripts/seed.mjs --clinic "$CLINICA" --email "$CORREO" --name "$NOMBRE" 2>/dev/null)"
  CLAVE="$(printf '%s\n' "$SALIDA" | sed -n 's/^Contraseña temporal.*: //p')"
  [ -n "$CLAVE" ] || alto "No se pudo crear el usuario: $SALIDA"
  printf 'Clínica: %s\nUsuario: %s\nContraseña temporal: %s\n' "$CLINICA" "$CORREO" "$CLAVE" > "$CARPETA/primer-acceso.txt"
  chmod 600 "$CARPETA/primer-acceso.txt"
  cat <<EOF

  ┌──────────────────────────────────────────────────────────
  │  Dirección:            https://localhost
  │  Usuario:              $CORREO
  │  Contraseña temporal:  $CLAVE
  └──────────────────────────────────────────────────────────
  (También quedó guardado en $CARPETA/primer-acceso.txt)
EOF
else
  verde "Tu clínica ya existe: entra con tu correo y tu contraseña."
fi

cat <<'EOF'

Al abrir el navegador:
  • Aparece «La conexión no es privada»: es normal en una prueba en tu Mac.
      Safari: «Mostrar detalles» → «visitar este sitio web».
      Chrome: «Configuración avanzada» → «Acceder a localhost».
  • Entra con tu correo y la contraseña temporal.
  • Escanea el código QR con Google Authenticator o Microsoft Authenticator en tu celular.
  • Elige tu contraseña definitiva (12 caracteres o más).

EOF
open https://localhost 2>/dev/null || true
