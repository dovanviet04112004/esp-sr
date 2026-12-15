#!/bin/sh
# The worker's own role (KEHOACH 10.2): it may connect and, once the job tables exist, read them and write their outcomes.
# Runs from docker-entrypoint-initdb.d on a fresh volume and from make web-up on every start; repeating it changes nothing.
set -eu
: "${POSTGRES_WORKER_PASSWORD:?set POSTGRES_WORKER_PASSWORD in deploy/.env}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v worker_password="$POSTGRES_WORKER_PASSWORD" -v db="$POSTGRES_DB" <<'SQL'
SELECT format('CREATE ROLE sr_worker LOGIN PASSWORD %L', :'worker_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sr_worker') \gexec
SELECT format('ALTER ROLE sr_worker PASSWORD %L', :'worker_password') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO sr_worker', :'db') \gexec
GRANT USAGE ON SCHEMA public TO sr_worker;
DO $$
BEGIN
  IF to_regclass('public."Job"') IS NOT NULL THEN
    GRANT SELECT ON "Job" TO sr_worker;
    GRANT UPDATE ("status", "progress", "host", "commit", "beatAt", "exitCode", "reason", "logChunks", "newRuns", "resumeFrom", "startedAt", "finishedAt") ON "Job" TO sr_worker;
    GRANT SELECT, INSERT, UPDATE ON "Worker" TO sr_worker;
  END IF;
  IF to_regclass('public."Chain"') IS NOT NULL THEN
    GRANT UPDATE ("params") ON "Job" TO sr_worker;
    GRANT SELECT ON "Chain" TO sr_worker;
    GRANT UPDATE ("status", "host", "run", "ladder", "startedAt", "finishedAt") ON "Chain" TO sr_worker;
  END IF;
END $$;
SQL
