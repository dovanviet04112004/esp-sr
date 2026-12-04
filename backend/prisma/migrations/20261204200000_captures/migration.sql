-- Board C's captures, their boxes, and the newest part of each kind a board sent under a capture's name (KEHOACH 10.5, 10.6).
CREATE TYPE "CaptureMode" AS ENUM ('PHOTO', 'JOURNAL');

CREATE TYPE "CaptureClock" AS ENUM ('BOARD', 'RECEIVED', 'UNKNOWN');

CREATE TYPE "CaptureArrivalKind" AS ENUM ('IMAGE', 'NOTE', 'RECORD');

CREATE TABLE "Capture" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "boot" BIGINT NOT NULL,
    "captureSeq" BIGINT NOT NULL,
    "uptimeMs" BIGINT NOT NULL,
    "mode" "CaptureMode" NOT NULL,
    "takenAt" TIMESTAMP(3),
    "clock" "CaptureClock" NOT NULL,
    "listedAt" TIMESTAMP(3) NOT NULL,
    "late" BOOLEAN NOT NULL,
    "imageBytes" INTEGER NOT NULL,
    "imageKey" TEXT,
    "imageSha256" TEXT,
    "noteBytes" INTEGER NOT NULL,
    "noteMs" INTEGER NOT NULL,
    "noteDropped" INTEGER NOT NULL,
    "noteKey" TEXT,
    "noteSha256" TEXT,
    "noteText" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "detectMs" INTEGER,
    "sensors" JSONB,
    "latE7" INTEGER,
    "lonE7" INTEGER,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Capture_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Detection" (
    "id" BIGSERIAL NOT NULL,
    "captureId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scorePermille" INTEGER NOT NULL,
    "x1" INTEGER NOT NULL,
    "y1" INTEGER NOT NULL,
    "x2" INTEGER NOT NULL,
    "y2" INTEGER NOT NULL,

    CONSTRAINT "Detection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CaptureArrival" (
    "deviceId" TEXT NOT NULL,
    "boot" BIGINT NOT NULL,
    "captureSeq" BIGINT NOT NULL,
    "kind" "CaptureArrivalKind" NOT NULL,
    "objectKey" TEXT,
    "sha256" TEXT,
    "bytes" INTEGER,
    "record" JSONB,
    "uptimeMs" BIGINT,
    "receivedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CaptureArrival_pkey" PRIMARY KEY ("deviceId","boot","captureSeq","kind")
);

CREATE INDEX "Capture_listedAt_id_idx" ON "Capture"("listedAt", "id");

CREATE INDEX "Capture_deviceId_listedAt_id_idx" ON "Capture"("deviceId", "listedAt", "id");

CREATE UNIQUE INDEX "Capture_deviceId_boot_captureSeq_uptimeMs_key" ON "Capture"("deviceId", "boot", "captureSeq", "uptimeMs");

CREATE INDEX "Detection_captureId_idx" ON "Detection"("captureId");

CREATE INDEX "Detection_name_captureId_idx" ON "Detection"("name", "captureId");

CREATE INDEX "CaptureArrival_kind_deviceId_idx" ON "CaptureArrival"("kind", "deviceId");

ALTER TABLE "Capture" ADD CONSTRAINT "Capture_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Detection" ADD CONSTRAINT "Detection_captureId_fkey" FOREIGN KEY ("captureId") REFERENCES "Capture"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CaptureArrival" ADD CONSTRAINT "CaptureArrival_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;
