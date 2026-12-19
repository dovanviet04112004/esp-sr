-- The one-press swap of a board's vision model with its pictures' objects (KEHOACH 10.10, E16-T78); at most one runs per
-- board, which the partial unique index holds where two presses race.
-- CreateEnum
CREATE TYPE "VisionSwitchStep" AS ENUM ('SET', 'OTA', 'PRUNE', 'DONE', 'CANCELLED');

-- CreateTable
CREATE TABLE "VisionSwitch" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "step" "VisionSwitchStep" NOT NULL DEFAULT 'SET',
    "picks" JSONB NOT NULL,
    "dropped" JSONB,
    "fromVersion" INTEGER NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VisionSwitch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VisionSwitch_deviceId_createdAt_idx" ON "VisionSwitch"("deviceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VisionSwitch_running" ON "VisionSwitch"("deviceId") WHERE "step" IN ('SET', 'OTA', 'PRUNE');

-- AddForeignKey
ALTER TABLE "VisionSwitch" ADD CONSTRAINT "VisionSwitch_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisionSwitch" ADD CONSTRAINT "VisionSwitch_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisionSwitch" ADD CONSTRAINT "VisionSwitch_setId_fkey" FOREIGN KEY ("setId") REFERENCES "CommandSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisionSwitch" ADD CONSTRAINT "VisionSwitch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
