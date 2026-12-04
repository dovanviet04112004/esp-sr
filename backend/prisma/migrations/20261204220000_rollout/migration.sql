-- The newest OTA offer of each board and the board's report after it, which the rollout reads its state from (KEHOACH 10.10).
ALTER TABLE "Device" ADD COLUMN     "otaLinkExpiresAt" TIMESTAMP(3),
ADD COLUMN     "otaOfferedAt" TIMESTAMP(3),
ADD COLUMN     "otaOfferedById" TEXT,
ADD COLUMN     "otaReleaseId" TEXT,
ADD COLUMN     "otaReportAt" TIMESTAMP(3),
ADD COLUMN     "otaReportFw" TEXT,
ADD COLUMN     "otaReportResult" TEXT;

CREATE INDEX "Device_otaReleaseId_idx" ON "Device"("otaReleaseId");

ALTER TABLE "Device" ADD CONSTRAINT "Device_otaReleaseId_fkey" FOREIGN KEY ("otaReleaseId") REFERENCES "Release"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Device" ADD CONSTRAINT "Device_otaOfferedById_fkey" FOREIGN KEY ("otaOfferedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
