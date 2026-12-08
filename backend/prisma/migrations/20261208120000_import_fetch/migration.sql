-- A corpus a worker fetches from outside: a Hub dataset at a pinned commit, or a zip at an https URL (KEHOACH 10.9).
ALTER TYPE "ImportWay" ADD VALUE 'FETCH';

ALTER TABLE "ImportBatch" ADD COLUMN "fetchFrom" TEXT,
ADD COLUMN "fetchPin" TEXT,
ADD COLUMN "fetchInclude" TEXT;
