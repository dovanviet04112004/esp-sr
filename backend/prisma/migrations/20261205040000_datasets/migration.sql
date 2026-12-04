-- Datasets the web freezes from accepted samples, and each recording their manifest holds (KEHOACH 10.9).
-- CreateEnum
CREATE TYPE "DatasetRole" AS ENUM ('TRAIN', 'VAL', 'TEST');

-- CreateEnum
CREATE TYPE "TextSource" AS ENUM ('PHRASE', 'PERSON', 'ASR');

-- CreateTable
CREATE TABLE "Dataset" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "note" TEXT,
    "rule" JSONB NOT NULL,
    "valShare" DOUBLE PRECISION NOT NULL,
    "testShare" DOUBLE PRECISION NOT NULL,
    "allowAsr" BOOLEAN NOT NULL DEFAULT false,
    "manifestKey" TEXT NOT NULL,
    "manifestSha256" TEXT NOT NULL,
    "manifestBytes" INTEGER NOT NULL,
    "roles" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnSpeaker" TEXT,

    CONSTRAINT "Dataset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DatasetItem" (
    "id" BIGSERIAL NOT NULL,
    "datasetId" TEXT NOT NULL,
    "sampleId" TEXT,
    "bucket" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "file" TEXT NOT NULL,
    "speaker" TEXT NOT NULL,
    "source" "SampleSource" NOT NULL,
    "role" "DatasetRole" NOT NULL,
    "textSource" "TextSource" NOT NULL,
    "text" TEXT NOT NULL,
    "words" JSONB NOT NULL,
    "durationMs" INTEGER NOT NULL,

    CONSTRAINT "DatasetItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Dataset_createdAt_id_idx" ON "Dataset"("createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Dataset_name_version_key" ON "Dataset"("name", "version");

-- CreateIndex
CREATE INDEX "DatasetItem_datasetId_role_speaker_idx" ON "DatasetItem"("datasetId", "role", "speaker");

-- CreateIndex
CREATE INDEX "DatasetItem_speaker_idx" ON "DatasetItem"("speaker");

-- CreateIndex
CREATE INDEX "DatasetItem_sampleId_idx" ON "DatasetItem"("sampleId");

-- CreateIndex
CREATE UNIQUE INDEX "DatasetItem_datasetId_file_key" ON "DatasetItem"("datasetId", "file");

-- AddForeignKey
ALTER TABLE "Dataset" ADD CONSTRAINT "Dataset_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetItem" ADD CONSTRAINT "DatasetItem_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "Dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DatasetItem" ADD CONSTRAINT "DatasetItem_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "Sample"("id") ON DELETE SET NULL ON UPDATE CASCADE;
