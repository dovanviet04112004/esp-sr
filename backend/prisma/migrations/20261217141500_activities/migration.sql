-- CreateEnum
CREATE TYPE "CommandSetKind" AS ENUM ('COMMANDS', 'ACTIVITIES');

-- CreateEnum
CREATE TYPE "ActionKind" AS ENUM ('PHOTO', 'NOTE');

-- CreateEnum
CREATE TYPE "VoiceState" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "EntryState" AS ENUM ('OPEN', 'DONE', 'STOPPED', 'TIMEOUT');

-- AlterTable
ALTER TABLE "Capture" ADD COLUMN     "attempt" INTEGER,
ADD COLUMN     "entryId" TEXT,
ADD COLUMN     "step" INTEGER;

-- AlterTable
ALTER TABLE "CommandSet" ADD COLUMN     "kind" "CommandSetKind" NOT NULL DEFAULT 'COMMANDS';

-- AlterTable
ALTER TABLE "CommandSetItem" ADD COLUMN     "reply" TEXT;

-- AlterTable
ALTER TABLE "Device" ADD COLUMN     "activitiesDigest" TEXT,
ADD COLUMN     "activitiesRefusal" TEXT,
ADD COLUMN     "activitiesSentAt" TIMESTAMP(3),
ADD COLUMN     "activitiesVersion" INTEGER,
ADD COLUMN     "commandsClips" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "CommandSetActivity" (
    "setId" TEXT NOT NULL,
    "activityId" TEXT NOT NULL,

    CONSTRAINT "CommandSetActivity_pkey" PRIMARY KEY ("setId","activityId")
);

-- CreateTable
CREATE TABLE "Activity" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phrase" TEXT NOT NULL,
    "sayOpen" TEXT,
    "sayDone" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityAction" (
    "activityId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "ActionKind" NOT NULL,
    "objects" TEXT[],
    "checks" TEXT[],
    "skipAfter" INTEGER,
    "sayAsk" TEXT,
    "sayMissing" TEXT,

    CONSTRAINT "ActivityAction_pkey" PRIMARY KEY ("activityId","position")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "VoiceClip" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "state" "VoiceState" NOT NULL DEFAULT 'PENDING',
    "sha256" TEXT,
    "bytes" INTEGER,
    "claimId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "round" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoiceClip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivitySend" (
    "deviceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "set" JSONB NOT NULL,
    "rules" JSONB NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentById" TEXT,

    CONSTRAINT "ActivitySend_pkey" PRIMARY KEY ("deviceId","version")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "boot" BIGINT,
    "startedMs" BIGINT,
    "version" INTEGER,
    "activityId" TEXT,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rule" JSONB NOT NULL,
    "state" "EntryState" NOT NULL DEFAULT 'OPEN',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "ownerId" TEXT,
    "assignedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommandSetActivity_activityId_idx" ON "CommandSetActivity"("activityId");

-- CreateIndex
CREATE UNIQUE INDEX "Activity_key_key" ON "Activity"("key");

-- CreateIndex
CREATE UNIQUE INDEX "Activity_name_key" ON "Activity"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Activity_phrase_key" ON "Activity"("phrase");

-- CreateIndex
CREATE UNIQUE INDEX "VoiceClip_text_key" ON "VoiceClip"("text");

-- CreateIndex
CREATE INDEX "VoiceClip_sha256_idx" ON "VoiceClip"("sha256");

-- CreateIndex
CREATE INDEX "JournalEntry_startedAt_id_idx" ON "JournalEntry"("startedAt", "id");

-- CreateIndex
CREATE INDEX "JournalEntry_deviceId_startedAt_id_idx" ON "JournalEntry"("deviceId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "JournalEntry_ownerId_startedAt_id_idx" ON "JournalEntry"("ownerId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "JournalEntry_key_startedAt_id_idx" ON "JournalEntry"("key", "startedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_deviceId_boot_startedMs_key" ON "JournalEntry"("deviceId", "boot", "startedMs");

-- CreateIndex
CREATE INDEX "Capture_entryId_idx" ON "Capture"("entryId");

-- AddForeignKey
ALTER TABLE "CommandSetActivity" ADD CONSTRAINT "CommandSetActivity_setId_fkey" FOREIGN KEY ("setId") REFERENCES "CommandSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandSetActivity" ADD CONSTRAINT "CommandSetActivity_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Capture" ADD CONSTRAINT "Capture_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityAction" ADD CONSTRAINT "ActivityAction_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivitySend" ADD CONSTRAINT "ActivitySend_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivitySend" ADD CONSTRAINT "ActivitySend_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The work nobody foresaw (KEHOACH 10.17): any picture, skipped at will, and a note of what was done; and the set to hold
-- it and whatever kinds of work staff add.
INSERT INTO "Activity" ("id", "key", "name", "phrase", "updatedAt")
VALUES (gen_random_uuid()::text, 'viec_khac', 'Việc khác', 'việc khác', CURRENT_TIMESTAMP);
INSERT INTO "ActivityAction" ("activityId", "position", "kind", "objects", "checks", "skipAfter", "sayAsk")
SELECT "id", 0, 'PHOTO'::"ActionKind", ARRAY[]::TEXT[], ARRAY['DARK', 'BRIGHT', 'BLURRY'], 0, NULL FROM "Activity" WHERE "key" = 'viec_khac'
UNION ALL
SELECT "id", 1, 'NOTE'::"ActionKind", ARRAY[]::TEXT[], ARRAY[]::TEXT[], NULL, 'Mời bạn nói việc vừa làm.' FROM "Activity" WHERE "key" = 'viec_khac';
INSERT INTO "CommandSet" ("id", "name", "kind", "updatedAt")
VALUES (gen_random_uuid()::text, 'Nhật ký', 'ACTIVITIES', CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;
INSERT INTO "CommandSetActivity" ("setId", "activityId")
SELECT s."id", a."id" FROM "CommandSet" s, "Activity" a WHERE s."name" = 'Nhật ký' AND s."kind" = 'ACTIVITIES' AND a."key" = 'viec_khac';
