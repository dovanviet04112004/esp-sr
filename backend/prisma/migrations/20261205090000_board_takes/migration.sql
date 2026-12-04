-- Samples recorded through a board's microphone: one row per press of Thu, its id the sampleId of RECORD_SAMPLE (KEHOACH 10.7).
-- CreateEnum
CREATE TYPE "BoardTakeState" AS ENUM ('ASKED', 'RECORDED', 'FAILED');

-- CreateTable
CREATE TABLE "BoardTake" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "phraseId" TEXT NOT NULL,
    "style" "SampleStyle" NOT NULL,
    "take" INTEGER NOT NULL,
    "seconds" INTEGER NOT NULL,
    "state" "BoardTakeState" NOT NULL DEFAULT 'ASKED',
    "reason" TEXT,
    "sampleId" TEXT,
    "askedById" TEXT,
    "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "BoardTake_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardTake_sampleId_key" ON "BoardTake"("sampleId");

-- CreateIndex
CREATE INDEX "BoardTake_sessionId_askedAt_idx" ON "BoardTake"("sessionId", "askedAt");

-- CreateIndex
CREATE INDEX "BoardTake_deviceId_state_idx" ON "BoardTake"("deviceId", "state");

-- AddForeignKey
ALTER TABLE "BoardTake" ADD CONSTRAINT "BoardTake_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "RecordingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardTake" ADD CONSTRAINT "BoardTake_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardTake" ADD CONSTRAINT "BoardTake_phraseId_fkey" FOREIGN KEY ("phraseId") REFERENCES "Phrase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardTake" ADD CONSTRAINT "BoardTake_sampleId_fkey" FOREIGN KEY ("sampleId") REFERENCES "Sample"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardTake" ADD CONSTRAINT "BoardTake_askedById_fkey" FOREIGN KEY ("askedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
