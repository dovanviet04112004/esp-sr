#!/bin/sh
# Buckets of the web system (KEHOACH 10.2), private, created once; repeating it changes nothing.
set -eu
mc alias set sr "${MINIO_ENDPOINT:-http://minio:9000}" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
for bucket in samples captures boardfiles voices datasets imports models firmware logs backups; do
  mc mb --ignore-existing "sr/$bucket"
  mc anonymous set none "sr/$bucket" >/dev/null
done
