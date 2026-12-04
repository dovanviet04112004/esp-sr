-- Reminder rules, their firings, and the notifications people get from them (KEHOACH 10.11).
-- CreateEnum
CREATE TYPE "RuleScope" AS ENUM ('ALL', 'OWNER', 'DEVICE');

-- CreateEnum
CREATE TYPE "RuleTrigger" AS ENUM ('DEVICE_OFFLINE', 'GPS_LOST', 'ANTENNA_OPEN', 'TEMP_ABOVE', 'ADC_ABOVE', 'IR_ACTIVE', 'GEOFENCE_EXIT', 'DETECTION', 'JOB_FAILED', 'SAMPLES_WAITING', 'DAILY_SILENT');

-- CreateEnum
CREATE TYPE "RuleAction" AS ENUM ('NOTIFY', 'TODO', 'CAPTURE');

-- CreateEnum
CREATE TYPE "NoticeKind" AS ENUM ('RULE');

-- CreateEnum
CREATE TYPE "NoticeLevel" AS ENUM ('INFO', 'TODO');

-- CreateTable
CREATE TABLE "Rule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "scope" "RuleScope" NOT NULL,
    "ownerId" TEXT,
    "deviceId" TEXT,
    "trigger" "RuleTrigger" NOT NULL,
    "params" JSONB NOT NULL,
    "action" "RuleAction" NOT NULL,
    "cooldownMin" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleFire" (
    "id" BIGSERIAL NOT NULL,
    "ruleId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "deviceId" TEXT,
    "detail" JSONB NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuleFire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "NoticeKind" NOT NULL,
    "level" "NoticeLevel" NOT NULL,
    "ruleId" TEXT,
    "deviceId" TEXT,
    "detail" JSONB NOT NULL,
    "readAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Rule_active_trigger_idx" ON "Rule"("active", "trigger");

-- CreateIndex
CREATE INDEX "Rule_createdById_createdAt_idx" ON "Rule"("createdById", "createdAt");

-- CreateIndex
CREATE INDEX "RuleFire_ruleId_subject_firedAt_idx" ON "RuleFire"("ruleId", "subject", "firedAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_id_idx" ON "Notification"("userId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- AddForeignKey
ALTER TABLE "Rule" ADD CONSTRAINT "Rule_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rule" ADD CONSTRAINT "Rule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rule" ADD CONSTRAINT "Rule_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleFire" ADD CONSTRAINT "RuleFire_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "Rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "Rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
