-- CreateEnum
CREATE TYPE "ImportKind" AS ENUM ('SPEECH', 'NOISE', 'RIR');

-- CreateEnum
CREATE TYPE "ImportWay" AS ENUM ('UPLOAD', 'SERVER');

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ImportKind" NOT NULL,
    "source" TEXT NOT NULL,
    "license" TEXT NOT NULL,
    "way" "ImportWay" NOT NULL,
    "sizeBytes" BIGINT,
    "sha256" TEXT,
    "jobId" TEXT,
    "clips" INTEGER,
    "kept" INTEGER,
    "reasons" JSONB,
    "firstRejects" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_name_key" ON "ImportBatch"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_jobId_key" ON "ImportBatch"("jobId");

-- CreateIndex
CREATE INDEX "ImportBatch_createdAt_id_idx" ON "ImportBatch"("createdAt", "id");

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
