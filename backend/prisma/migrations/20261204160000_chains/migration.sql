-- Chains of make goals run in order on one machine, and the step columns of their jobs (KEHOACH 10.5, 10.9).
ALTER TYPE "JobStatus" ADD VALUE 'WAITING';

ALTER TABLE "Job" ADD COLUMN     "chainId" TEXT,
ADD COLUMN     "makesRun" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "needs" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "step" INTEGER,
ADD COLUMN     "takesRun" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Worker" ADD COLUMN     "chains" JSONB NOT NULL DEFAULT '[]';

CREATE TABLE "Chain" (
    "id" TEXT NOT NULL,
    "chain" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "params" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "gpu" BOOLEAN NOT NULL DEFAULT false,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "host" TEXT,
    "run" TEXT,
    "retryOfId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Chain_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Chain_status_createdAt_idx" ON "Chain"("status", "createdAt");

CREATE INDEX "Job_chainId_step_idx" ON "Job"("chainId", "step");

ALTER TABLE "Job" ADD CONSTRAINT "Job_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "Chain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Chain" ADD CONSTRAINT "Chain_retryOfId_fkey" FOREIGN KEY ("retryOfId") REFERENCES "Chain"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Chain" ADD CONSTRAINT "Chain_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One definition of a chain's state from its steps, for the api and the worker alike.
-- plpgsql: the new enum value is only read when the function runs, after this migration commits.
CREATE FUNCTION settle_chain(chain_id TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  next_status TEXT;
BEGIN
  SELECT CASE
           WHEN bool_or(j."status" = 'CANCELLING') THEN 'CANCELLING'
           WHEN bool_or(j."status" = 'RUNNING') THEN 'RUNNING'
           WHEN bool_or(j."status" = 'FAILED') THEN 'FAILED'
           WHEN bool_or(j."status" = 'CANCELLED') THEN 'CANCELLED'
           WHEN bool_and(j."status" = 'DONE') THEN 'DONE'
           WHEN (SELECT w."status"::TEXT FROM "Job" w WHERE w."chainId" = chain_id AND w."status" <> 'DONE'
                  ORDER BY w."step" LIMIT 1) = 'WAITING' THEN 'WAITING'
           WHEN bool_or(j."status" = 'DONE') THEN 'RUNNING'
           ELSE 'QUEUED'
         END
    INTO next_status
    FROM "Job" j
   WHERE j."chainId" = chain_id;
  UPDATE "Chain"
     SET "status" = next_status::"JobStatus",
         "startedAt" = (SELECT min(j."startedAt") FROM "Job" j WHERE j."chainId" = chain_id),
         "finishedAt" = CASE WHEN next_status IN ('DONE', 'FAILED', 'CANCELLED') THEN COALESCE("finishedAt", now()) END
   WHERE "id" = chain_id;
END $$;

-- Steps not yet started end with the reason given, then the chain settles: a broken or cancelled step stops it.
CREATE FUNCTION stop_chain(chain_id TEXT, why TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Job" SET "status" = 'CANCELLED', "reason" = why, "finishedAt" = now()
   WHERE "chainId" = chain_id AND "status" IN ('QUEUED', 'WAITING');
  PERFORM settle_chain(chain_id);
END $$;
