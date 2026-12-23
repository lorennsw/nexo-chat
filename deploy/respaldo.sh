#!/usr/bin/env bash
# Copia de seguridad de la base de datos y los archivos. Guarda las 7 últimas en /var/backups/nexo
set -euo pipefail
umask 077
DIR=/var/backups/nexo
mkdir -p "$DIR"
STAMP="$(date +%F)"
runuser -u postgres -- pg_dump -Fc nexo > "$DIR/db-$STAMP.dump"
tar -czf "$DIR/files-$STAMP.tar.gz" -C /var/lib/nexo files
ls -1t "$DIR"/db-*.dump | tail -n +8 | xargs -r rm --
ls -1t "$DIR"/files-*.tar.gz | tail -n +8 | xargs -r rm --
