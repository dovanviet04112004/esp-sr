-- AlterTable
ALTER TABLE "Capture" ADD COLUMN     "visionVersion" TEXT;

-- CreateIndex
CREATE INDEX "Capture_visionVersion_idx" ON "Capture"("visionVersion");

-- Captures older than this column ran the one vision image their board reports now: the detect line of
-- models.lock.json has not changed since before the first capture (KEHOACH 10.5).
UPDATE "Capture" c SET "visionVersion" = d."visionVersion"
  FROM "Device" d
 WHERE d."deviceId" = c."deviceId" AND c."detectMs" IS NOT NULL AND d."visionVersion" IS NOT NULL;
