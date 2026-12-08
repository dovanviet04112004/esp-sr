-- A dataset flagged "Dùng để học" for the command model or one wake word (KEHOACH 10.9).
CREATE TYPE "DatasetUseTarget" AS ENUM ('COMMAND', 'WAKE');

CREATE TABLE "DatasetUse" (
    "id" TEXT NOT NULL,
    "datasetId" TEXT NOT NULL,
    "target" "DatasetUseTarget" NOT NULL,
    "wakeId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DatasetUse_pkey" PRIMARY KEY ("id")
);

-- NULLS NOT DISTINCT: a dataset is flagged for the command model once, though COMMAND rows have no wake word.
CREATE UNIQUE INDEX "DatasetUse_datasetId_target_wakeId_key" ON "DatasetUse"("datasetId", "target", "wakeId") NULLS NOT DISTINCT;
CREATE INDEX "DatasetUse_target_wakeId_idx" ON "DatasetUse"("target", "wakeId");
ALTER TABLE "DatasetUse" ADD CONSTRAINT "DatasetUse_wake_only" CHECK (("target" = 'WAKE') = ("wakeId" IS NOT NULL));

ALTER TABLE "DatasetUse" ADD CONSTRAINT "DatasetUse_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "Dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DatasetUse" ADD CONSTRAINT "DatasetUse_wakeId_fkey" FOREIGN KEY ("wakeId") REFERENCES "Phrase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DatasetUse" ADD CONSTRAINT "DatasetUse_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
