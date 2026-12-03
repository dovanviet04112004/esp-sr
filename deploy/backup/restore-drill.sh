#!/bin/sh
# Proves the newest backup restores (KEHOACH 10.13): its sha256 hold, and its dump loads into a scratch database
# with the live database's tables and row counts. Leaves the live data alone. Run from make web-restore-drill.
set -eu
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${BACKUP_DIR:?set BACKUP_DIR in deploy/.env}"
last="$(find "$BACKUP_DIR" -mindepth 2 -maxdepth 2 -name SHA256SUMS -printf '%h\n' 2>/dev/null | sort | tail -n 1)"
[ -n "$last" ] || { echo "no backup under $BACKUP_DIR"; exit 1; }
(cd "$last" && sha256sum --quiet -c SHA256SUMS)
scratch=restore_drill
sql() { docker compose --profile web exec -T postgres psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -At "$@"; }
counts() {
  sql -d "$1" -c "SELECT string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()',
    query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text), ' '
    ORDER BY c.relname) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname = 'public'"
}
sql -d postgres -c "DROP DATABASE IF EXISTS $scratch" >/dev/null
sql -d postgres -c "CREATE DATABASE $scratch" >/dev/null
docker compose --profile web exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$scratch" --no-owner < "$last/postgres.dump"
live="$(counts "$POSTGRES_DB")"
restored="$(counts "$scratch")"
sql -d postgres -c "DROP DATABASE $scratch" >/dev/null
if [ "$live" != "$restored" ]; then
  echo "restore of $last differs from live: live [$live] restored [$restored]"
  exit 1
fi
echo "restore of $last holds: [$restored]"
