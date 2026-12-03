#!/bin/sh
# One backup of the web system into BACKUP_DIR/<UTC stamp>: a pg_dump and a mirror of every bucket, with their sha256,
# then the folders older than BACKUP_KEEP_DAYS go (KEHOACH 10.13). Run from make web-backup.
set -eu
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${BACKUP_DIR:?set BACKUP_DIR in deploy/.env}"
keep="${BACKUP_KEEP_DAYS:-14}"
out="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$out"
docker compose --profile web exec -T postgres pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > "$out/postgres.dump"
docker run --rm --network esp-sr_default -v "$out:/out" -e MINIO_ROOT_USER -e MINIO_ROOT_PASSWORD \
  --entrypoint sh "$MINIO_IMAGE" -c \
  'mkdir -p /out/minio && mc alias set sr http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null && mc mirror --quiet sr /out/minio'
sums="$(cd "$out" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum)"
# Written last and never renamed (a folder Docker Desktop mounted turns unreadable in WSL when renamed on /mnt):
# a folder without SHA256SUMS is a run that died, and the restore drill skips it.
printf '%s\n' "$sums" > "$out/SHA256SUMS"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime +"$keep" -exec rm -rf {} +
echo "backup in $out: $(wc -l < "$out/SHA256SUMS") files"
