#!/usr/bin/env bash
# Prueba de restauración: un respaldo que nunca se restauró no es un respaldo.
#
# Restaura el respaldo indicado (o el más reciente) en una base temporal y verifica:
#   1. que el archivo no cambió (sha256 del manifiesto),
#   2. que tiene la última migración y al menos los registros que reportó al crearse,
#   3. que la bitácora encadenada está íntegra en cada clínica,
#   4. con MASTER_KEY_V1, que la llave maestra descifra datos reales (CURP y un archivo de estudio con su sha256).
# Después borra la base temporal. Sale con código 1 si algo falla.
#
# Variables: AGE_IDENTITY (llave privada age), PG_ADMIN_URL (puede crear bases; termina en /postgres),
#            BACKUP_DIR, MASTER_KEY_V1 (opcional pero recomendada).
set -euo pipefail
umask 077

: "${AGE_IDENTITY:?Falta AGE_IDENTITY}"
: "${PG_ADMIN_URL:?Falta PG_ADMIN_URL}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/clinica}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
file="${1:-$(ls -1t "$BACKUP_DIR"/clinica-*.dump.age | head -1)}"
manifest="$file.json"
db="clinica_prueba_restauracion_$(date +%s)"
target="${PG_ADMIN_URL%/*}/$db"
fail=0
ok()  { echo "  ✔ $*"; }
bad() { echo "  ✘ $*"; fail=1; }
field() { node -e "const m=require(process.argv[1]); const v=process.argv[2].split('.').reduce((o,k)=>o[k],m); console.log(v)" "$manifest" "$1"; }

echo "Prueba de restauración de $(basename "$file")"
[[ -f "$manifest" ]] || { echo "Falta el manifiesto $manifest"; exit 1; }
[[ "$(sha256sum "$file" | cut -d' ' -f1)" == "$(field sha256)" ]] && ok "sha256 coincide" || bad "el archivo no coincide con su sha256"

cleanup() { psql "$PG_ADMIN_URL" -qc "DROP DATABASE IF EXISTS \"$db\"" >/dev/null 2>&1 || true; }
trap cleanup EXIT
psql "$PG_ADMIN_URL" -qc "CREATE DATABASE \"$db\""
start=$(date +%s)
if age --decrypt --identity "$AGE_IDENTITY" "$file" | pg_restore --no-owner --no-privileges --exit-on-error --dbname "$target" 2> "/tmp/$db.err"; then
  ok "restaurado en $(( $(date +%s) - start )) s"
else
  bad "pg_restore falló: $(tail -3 "/tmp/$db.err")"; rm -f "/tmp/$db.err"; exit 1
fi
rm -f "/tmp/$db.err"

q() { psql "$target" -Atc "$1"; }
[[ "$(q "SELECT max(name) FROM schema_migrations")" == "$(field lastMigration)" ]] && ok "migración $(field lastMigration)" || bad "la última migración no coincide"
for t in patients appointments audit study_files; do
  table=$t; [[ $t == audit ]] && table=audit.audit_log
  got=$(q "SELECT count(*) FROM $table"); want=$(field "counts.$t")
  (( got >= want )) && ok "$t: $got registros" || bad "$t: $got registros, se esperaban $want"
done
broken=$(q "SELECT count(*) FROM clinics c WHERE audit.verify_chain(c.id) IS NOT NULL")
[[ "$broken" == "0" ]] && ok "bitácora encadenada íntegra" || bad "bitácora alterada en $broken clínica(s)"

if [[ -n "${MASTER_KEY_V1:-}" ]]; then
  rc=0; DATABASE_URL="$target" node "$REPO/db/scripts/check-decrypt.mjs" || rc=$?
  case "$rc" in
    0) ok "la llave maestra descifra los datos" ;;
    3) echo "  · la llave maestra se comprobará cuando haya datos cifrados" ;;
    *) bad "la llave maestra NO descifra los datos" ;;
  esac
else
  echo "  · sin MASTER_KEY_V1: no se comprobó el descifrado"
fi

if (( fail )); then echo "RESULTADO: FALLÓ"; exit 1; fi
echo "RESULTADO: OK"
