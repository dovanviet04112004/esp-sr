-- Jobs a worker runs and the workers that run them (KEHOACH 10.5, 10.9).
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'CANCELLING', 'DONE', 'FAILED', 'CANCELLED');

CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "params" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "gpu" BOOLEAN NOT NULL DEFAULT false,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "progress" DOUBLE PRECISION,
    "host" TEXT,
    "commit" TEXT,
    "beatAt" TIMESTAMP(3),
    "exitCode" INTEGER,
    "reason" TEXT,
    "logChunks" INTEGER NOT NULL DEFAULT 0,
    "newRuns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Worker" (
    "name" TEXT NOT NULL,
    "gpu" BOOLEAN NOT NULL,
    "commit" TEXT NOT NULL,
    "goals" JSONB NOT NULL,
    "beatAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Worker_pkey" PRIMARY KEY ("name")
);

CREATE INDEX "Job_status_createdAt_idx" ON "Job"("status", "createdAt");

ALTER TABLE "Job" ADD CONSTRAINT "Job_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
