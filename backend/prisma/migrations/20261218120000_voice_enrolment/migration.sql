-- Voice enrolment on the board's page and who spoke each journal note (KEHOACH 10.18): passages, enrolment sessions,
-- people who left a board kept with removedAt, a person added back linked to who they were, voiceprints, note speakers.
-- CreateEnum
CREATE TYPE "SessionPurpose" AS ENUM ('SAMPLES', 'ENROL');

-- AlterEnum
ALTER TYPE "PhraseKind" ADD VALUE 'PASSAGE';

-- AlterTable
ALTER TABLE "Phrase" ADD COLUMN     "position" INTEGER;

-- AlterTable
ALTER TABLE "Speaker" ADD COLUMN     "formerId" TEXT;

-- AlterTable
ALTER TABLE "DeviceRecorder" ADD COLUMN     "removedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "RecordingSession" ADD COLUMN     "purpose" "SessionPurpose" NOT NULL DEFAULT 'SAMPLES';

-- CreateTable
CREATE TABLE "Voiceprint" (
    "id" TEXT NOT NULL,
    "speakerId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "vector" BYTEA NOT NULL,
    "dims" INTEGER NOT NULL,
    "speechMs" INTEGER NOT NULL,
    "sampleIds" TEXT[],
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Voiceprint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NoteSpeaker" (
    "captureId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "vector" BYTEA NOT NULL,
    "speakerId" TEXT,
    "score" DOUBLE PRECISION,
    "scoredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NoteSpeaker_pkey" PRIMARY KEY ("captureId","model")
);

-- CreateIndex
CREATE UNIQUE INDEX "Voiceprint_speakerId_model_key" ON "Voiceprint"("speakerId", "model");

-- CreateIndex
CREATE INDEX "NoteSpeaker_speakerId_idx" ON "NoteSpeaker"("speakerId");

-- CreateIndex
CREATE INDEX "Speaker_formerId_idx" ON "Speaker"("formerId");

-- CreateIndex
CREATE INDEX "DeviceRecorder_deviceId_removedAt_idx" ON "DeviceRecorder"("deviceId", "removedAt");

-- AddForeignKey
ALTER TABLE "Speaker" ADD CONSTRAINT "Speaker_formerId_fkey" FOREIGN KEY ("formerId") REFERENCES "Speaker"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Voiceprint" ADD CONSTRAINT "Voiceprint_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NoteSpeaker" ADD CONSTRAINT "NoteSpeaker_captureId_fkey" FOREIGN KEY ("captureId") REFERENCES "Capture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NoteSpeaker" ADD CONSTRAINT "NoteSpeaker_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE SET NULL ON UPDATE CASCADE;
