-- CreateEnum
CREATE TYPE "SpeakerGender" AS ENUM ('MALE', 'FEMALE');

-- AlterTable
ALTER TABLE "RecordingSession" ADD COLUMN     "workId" TEXT;

-- AlterTable
ALTER TABLE "Speaker" ADD COLUMN     "gender" "SpeakerGender";

-- CreateTable
CREATE TABLE "BoardWork" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "phraseIds" TEXT[],
    "styles" "SampleStyle"[],
    "takes" INTEGER NOT NULL,
    "openedById" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,

    CONSTRAINT "BoardWork_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BoardWork_deviceId_closedAt_idx" ON "BoardWork"("deviceId", "closedAt");

-- CreateIndex
CREATE INDEX "BoardWork_closedAt_openedAt_idx" ON "BoardWork"("closedAt", "openedAt");

-- CreateIndex
CREATE INDEX "RecordingSession_workId_idx" ON "RecordingSession"("workId");

-- AddForeignKey
ALTER TABLE "BoardWork" ADD CONSTRAINT "BoardWork_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardWork" ADD CONSTRAINT "BoardWork_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardWork" ADD CONSTRAINT "BoardWork_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecordingSession" ADD CONSTRAINT "RecordingSession_workId_fkey" FOREIGN KEY ("workId") REFERENCES "BoardWork"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A board with open board sessions gets one open work from its newest session, and its open sessions join it.
INSERT INTO "BoardWork" ("id", "deviceId", "phraseIds", "styles", "takes", "openedById", "openedAt")
SELECT gen_random_uuid()::text, newest."deviceId", newest."phraseIds", newest."styles", newest."takes", newest."openedById", newest."openedAt"
FROM (
    SELECT DISTINCT ON ("deviceId") "deviceId", "phraseIds", "styles", "takes", "openedById", "openedAt"
    FROM "RecordingSession"
    WHERE "source" = 'BOARD' AND "closedAt" IS NULL AND "deviceId" IS NOT NULL
    ORDER BY "deviceId", "openedAt" DESC
) AS newest;

UPDATE "RecordingSession" AS session
SET "workId" = work."id"
FROM "BoardWork" AS work
WHERE session."deviceId" = work."deviceId" AND session."source" = 'BOARD' AND session."closedAt" IS NULL AND work."closedAt" IS NULL;
