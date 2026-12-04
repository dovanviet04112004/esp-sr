-- Phrases, speakers and their consents, recording sessions and samples (KEHOACH 10.5, 10.7, 10.8).
-- CreateEnum
CREATE TYPE "PhraseKind" AS ENUM ('WAKE', 'COMMAND');

-- CreateEnum
CREATE TYPE "SpeakerRegion" AS ENUM ('BAC', 'TRUNG', 'NAM');

-- CreateEnum
CREATE TYPE "ConsentPurpose" AS ENUM ('TRAINING', 'EVALUATION', 'SPEAKER_ID');

-- CreateEnum
CREATE TYPE "RecordingSource" AS ENUM ('BROWSER', 'BOARD');

-- CreateEnum
CREATE TYPE "SampleStyle" AS ENUM ('NORMAL', 'LOUD', 'SOFT', 'FAR', 'NEAR');

-- CreateEnum
CREATE TYPE "SampleSource" AS ENUM ('BOARD', 'BROWSER', 'IMPORT');

-- CreateEnum
CREATE TYPE "SampleStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'REVIEW');

-- CreateTable
CREATE TABLE "Phrase" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "kind" "PhraseKind" NOT NULL,
    "commandId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Phrase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Speaker" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT,
    "region" "SpeakerRegion",
    "birthYear" INTEGER,
    "note" TEXT,
    "erasedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Speaker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Consent" (
    "id" TEXT NOT NULL,
    "speakerId" TEXT NOT NULL,
    "purposes" "ConsentPurpose"[],
    "scope" TEXT NOT NULL,
    "signedOn" DATE NOT NULL,
    "expiresOn" DATE,
    "revokedAt" TIMESTAMP(3),
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecordingSession" (
    "id" TEXT NOT NULL,
    "speakerId" TEXT NOT NULL,
    "source" "RecordingSource" NOT NULL,
    "deviceId" TEXT,
    "phraseIds" TEXT[],
    "styles" "SampleStyle"[],
    "takes" INTEGER NOT NULL,
    "openedById" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "RecordingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sample" (
    "id" TEXT NOT NULL,
    "source" "SampleSource" NOT NULL,
    "sessionId" TEXT,
    "deviceId" TEXT,
    "speakerId" TEXT NOT NULL,
    "phraseId" TEXT,
    "commandId" TEXT,
    "style" "SampleStyle",
    "take" INTEGER NOT NULL DEFAULT 1,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "rateHz" INTEGER NOT NULL,
    "channels" INTEGER NOT NULL,
    "transcript" JSONB,
    "heard" TEXT,
    "cer" DOUBLE PRECISION,
    "status" "SampleStatus" NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Phrase_active_kind_idx" ON "Phrase"("active", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Phrase_kind_text_key" ON "Phrase"("kind", "text");

-- CreateIndex
CREATE UNIQUE INDEX "Speaker_code_key" ON "Speaker"("code");

-- CreateIndex
CREATE INDEX "Consent_speakerId_idx" ON "Consent"("speakerId");

-- CreateIndex
CREATE INDEX "RecordingSession_speakerId_idx" ON "RecordingSession"("speakerId");

-- CreateIndex
CREATE INDEX "RecordingSession_openedAt_idx" ON "RecordingSession"("openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Sample_objectKey_key" ON "Sample"("objectKey");

-- CreateIndex
CREATE INDEX "Sample_status_createdAt_idx" ON "Sample"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Sample_speakerId_idx" ON "Sample"("speakerId");

-- CreateIndex
CREATE INDEX "Sample_phraseId_idx" ON "Sample"("phraseId");

-- CreateIndex
CREATE INDEX "Sample_sessionId_idx" ON "Sample"("sessionId");

-- AddForeignKey
ALTER TABLE "Phrase" ADD CONSTRAINT "Phrase_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Speaker" ADD CONSTRAINT "Speaker_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consent" ADD CONSTRAINT "Consent_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Consent" ADD CONSTRAINT "Consent_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "RecordingSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_phraseId_fkey" FOREIGN KEY ("phraseId") REFERENCES "Phrase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sample" ADD CONSTRAINT "Sample_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Speaker codes come from this sequence, so two speakers added at once never share a spk_NNN.
CREATE SEQUENCE "Speaker_code_seq" START 1;
