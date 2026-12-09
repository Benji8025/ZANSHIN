#!/usr/bin/env bash
# Respaldo cifrado de la base de datos (todo vive en PostgreSQL: expedientes, archivos cifrados y bitácora).
#
#   pg_dump (formato custom) → age (cifrado para uno o más destinatarios) → BACKUP_DIR → copia externa con rclone.
#
# Variables (en /etc/clinica/backup.env):
#   DATABASE_OWNER_URL   conexión con el dueño del esquema (lectura completa)
#   AGE_RECIPIENTS_FILE  llaves públicas age, una por línea (servidor + llave fuera de línea de Dirección)
#   BACKUP_DIR           carpeta local (por omisión /var/backups/clinica)
#   BACKUP_KEEP_DAYS     respaldos diarios que se conservan (por omisión 14); además se guarda el del día 1 de cada mes por 12 meses
#   RCLONE_REMOTE        opcional, p. ej. «respaldo:clinica-respaldos» (Object Storage); vacío = sin copia externa
set -euo pipefail
umask 077

: "${DATABASE_OWNER_URL:?Falta DATABASE_OWNER_URL}"
: "${AGE_RECIPIENTS_FILE:?Falta AGE_RECIPIENTS_FILE}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/clinica}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="clinica-${STAMP}.dump.age"

mkdir -p "$BACKUP_DIR"
tmp="$(mktemp "$BACKUP_DIR/.parcial.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

# 1. Volcado y cifrado en un solo flujo: el respaldo nunca existe en claro en disco.
pg_dump --format=custom --compress=6 --no-password "$DATABASE_OWNER_URL" | age --encrypt --recipients-file "$AGE_RECIPIENTS_FILE" > "$tmp"

# 2. Manifiesto: con él la prueba de restauración sabe qué esperar.
last_migration="$(psql "$DATABASE_OWNER_URL" -Atc "SELECT max(name) FROM schema_migrations")"
counts="$(psql "$DATABASE_OWNER_URL" -Atc "SELECT json_build_object(
  'patients', (SELECT count(*) FROM patients), 'appointments', (SELECT count(*) FROM appointments),
  'audit', (SELECT count(*) FROM audit.audit_log), 'study_files', (SELECT count(*) FROM study_files))")"
sha="$(sha256sum "$tmp" | cut -d' ' -f1)"
mv "$tmp" "$BACKUP_DIR/$NAME"
trap - EXIT
cat > "$BACKUP_DIR/$NAME.json" <<JSON
{"file": "$NAME", "createdAt": "$STAMP", "sha256": "$sha", "bytes": $(stat -c %s "$BACKUP_DIR/$NAME"), "lastMigration": "$last_migration", "counts": $counts}
JSON
echo "Respaldo creado: $BACKUP_DIR/$NAME ($(du -h "$BACKUP_DIR/$NAME" | cut -f1))"

# 3. Copia fuera del servidor.
if [[ -n "${RCLONE_REMOTE:-}" ]]; then
  rclone copy --no-traverse "$BACKUP_DIR/$NAME" "$RCLONE_REMOTE/"
  rclone copy --no-traverse "$BACKUP_DIR/$NAME.json" "$RCLONE_REMOTE/"
  echo "Copiado a $RCLONE_REMOTE"
fi

# 4. Retención local: últimos KEEP_DAYS días + el primero de cada mes durante 12 meses.
find "$BACKUP_DIR" -maxdepth 1 -name 'clinica-*.dump.age' -mtime +"$KEEP_DAYS" -print0 |
  while IFS= read -r -d '' f; do
    day="$(basename "$f" | sed -E 's/^clinica-[0-9]{6}([0-9]{2}).*/\1/')"
    if [[ "$day" == "01" && -z "$(find "$f" -mtime +370)" ]]; then continue; fi
    rm -f "$f" "$f.json"
  done
