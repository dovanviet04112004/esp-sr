-- The people recorded on a board (KEHOACH 10.7): one owner, many recorders.
-- CreateTable
CREATE TABLE "DeviceRecorder" (
    "deviceId" TEXT NOT NULL,
    "speakerId" TEXT NOT NULL,
    "addedById" TEXT,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceRecorder_pkey" PRIMARY KEY ("deviceId","speakerId")
);

-- CreateIndex
CREATE INDEX "DeviceRecorder_speakerId_idx" ON "DeviceRecorder"("speakerId");

-- AddForeignKey
ALTER TABLE "DeviceRecorder" ADD CONSTRAINT "DeviceRecorder_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceRecorder" ADD CONSTRAINT "DeviceRecorder_speakerId_fkey" FOREIGN KEY ("speakerId") REFERENCES "Speaker"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Everyone with work on a board, open or done, already records there.
INSERT INTO "DeviceRecorder" ("deviceId", "speakerId", "addedById", "addedAt")
SELECT DISTINCT ON (s."deviceId", s."speakerId") s."deviceId", s."speakerId", s."openedById", s."openedAt"
  FROM "RecordingSession" s
 WHERE s."source" = 'BOARD' AND s."deviceId" IS NOT NULL
 ORDER BY s."deviceId", s."speakerId", s."openedAt";
