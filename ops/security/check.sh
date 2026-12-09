#!/usr/bin/env bash
# Revisión automática de la superficie pública: cabeceras, cookies, rutas protegidas,
# CSRF por Origin, tope de tamaño y límite de intentos (incluido el intento de saltarlo con X-Forwarded-For).
#   ops/security/check.sh https://agenda.tu-clinica.mx
#   CHECK_EMAIL=... CHECK_PASSWORD=... ops/security/check.sh ...   # además revisa la cookie de sesión
# Opciones: CURL_OPTS="-k" para certificados de prueba; SKIP_RATE=1 para no gastar el límite de intentos
# (la prueba deja bloqueado el inicio de sesión desde esta IP durante un minuto).
set -uo pipefail
BASE="${1:?uso: check.sh https://dominio}"; BASE="${BASE%/}"
C=(curl -s -o /dev/null ${CURL_OPTS:-} --max-time 20)
fails=0; ok() { printf '  \e[32m✔\e[0m %s\n' "$1"; }; bad() { printf '  \e[31m✘\e[0m %s\n' "$1"; fails=$((fails+1)); }
expect() { [[ "$2" == "$3" ]] && ok "$1 ($2)" || bad "$1: se esperaba $3, llegó $2"; }

echo "Cabeceras"
h="$(curl -sI ${CURL_OPTS:-} --max-time 20 "$BASE/login" | tr -d '\r')"
for want in 'strict-transport-security: max-age=' 'x-frame-options: DENY' 'x-content-type-options: nosniff' \
            'referrer-policy: no-referrer' 'permissions-policy: camera=()' "content-security-policy: default-src 'self'"; do
  grep -qi "^${want}" <<<"$h" && ok "$want" || bad "falta «$want»"
done
grep -qiE '^(x-powered-by|server):' <<<"$h" && bad "revela tecnología: $(grep -iE '^(x-powered-by|server):' <<<"$h" | tr '\n' ' ')" || ok "sin Server ni X-Powered-By"
api_h="$(curl -sI ${CURL_OPTS:-} --max-time 20 "$BASE/api/health" | tr -d '\r')"
grep -qi '^cache-control: no-store' <<<"$api_h" && ok "la API responde con Cache-Control: no-store" || bad "la API no envía Cache-Control: no-store"

if [[ "$BASE" == https://* ]]; then
  echo "HTTP → HTTPS"
  host="${BASE#https://}"; host="${host%%/*}"; host="${host%%:*}"   # el puerto 80 de siempre
  code="$("${C[@]}" -w '%{http_code}' "http://$host/login")"
  [[ "$code" =~ ^30[178]$ ]] && ok "redirige a HTTPS ($code)" || bad "http:// no redirige (código $code)"
fi

echo "Rutas protegidas sin sesión → 401"
for p in /api/auth/me /api/patients /api/appointments /api/cash/current /api/patients/00000000-0000-0000-0000-000000000000 /api/audit /api/arco /api/staff; do
  expect "GET $p" "$("${C[@]}" -w '%{http_code}' "$BASE$p")" 401
done

echo "Escritura desde otro origen → 403"
expect "POST /api/auth/login con Origin ajeno" \
  "$("${C[@]}" -w '%{http_code}' -X POST -H 'Origin: https://atacante.example' -H 'Content-Type: application/json' -d '{}' "$BASE/api/auth/login")" 403

echo "Tope de tamaño"
big="$(mktemp)"; head -c 20000000 /dev/zero | tr '\0' 'a' > "$big"
code="$("${C[@]}" -w '%{http_code}' -X POST -H 'Content-Type: application/json' --data-binary @"$big" "$BASE/api/auth/login")"
rm -f "$big"; [[ "$code" == 413 ]] && ok "cuerpo de 20 MB rechazado (413)" || bad "cuerpo de 20 MB: código $code"

echo "Errores sin detalles internos"
body="$(curl -s ${CURL_OPTS:-} --max-time 20 -X POST -H 'Content-Type: application/json' -d '{"email":1}' "$BASE/api/auth/login")"
grep -qiE 'stack|at .*\.js:|node_modules|postgres|SELECT ' <<<"$body" && bad "el error expone detalles: $body" || ok "error de validación sin rastros internos"

if [[ -n "${CHECK_EMAIL:-}" && -n "${CHECK_PASSWORD:-}" ]]; then
  echo "Cookie de sesión"
  ck="$(curl -s -D - -o /dev/null ${CURL_OPTS:-} -X POST -H 'Content-Type: application/json' \
        -d "$(printf '{"email":"%s","password":"%s"}' "$CHECK_EMAIL" "$CHECK_PASSWORD")" "$BASE/api/auth/login" | tr -d '\r' | grep -i '^set-cookie:')"
  for f in HttpOnly Secure 'SameSite=Strict'; do grep -qi "$f" <<<"$ck" && ok "cookie con $f" || bad "cookie sin $f"; done
  grep -q '__Host-clinica_sid=' <<<"$ck" && ok "cookie con prefijo __Host-" || bad "cookie sin prefijo __Host-"
fi

if [[ -z "${SKIP_RATE:-}" ]]; then
  echo "Límite de intentos de inicio de sesión"
  last=""; for i in $(seq 1 12); do
    last="$("${C[@]}" -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
            -d '{"email":"nadie@ejemplo.mx","password":"incorrecta-123"}' "$BASE/api/auth/login")"
  done
  expect "intento 12 en un minuto" "$last" 429
  expect "con X-Forwarded-For inventado sigue bloqueado" "$("${C[@]}" -w '%{http_code}' -X POST -H 'X-Forwarded-For: 203.0.113.9' \
    -H 'Content-Type: application/json' -d '{"email":"nadie@ejemplo.mx","password":"incorrecta-123"}' "$BASE/api/auth/login")" 429
fi

echo; if ((fails)); then echo "✘ $fails revisiones fallaron"; exit 1; else echo "✔ todo en orden"; fi
