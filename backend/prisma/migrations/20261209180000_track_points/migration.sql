-- The walked track of KEHOACH 3.20, one row per record of a board's TRK files, split by UTC month of "at" like
-- SensorReading so whole expired months drop.
CREATE TYPE "TrackKind" AS ENUM ('POINT', 'STOP');

CREATE TABLE "TrackPoint" (
    "id" BIGSERIAL NOT NULL,
    "deviceId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" "TrackKind" NOT NULL,
    "boot" BIGINT NOT NULL,
    "latE7" INTEGER NOT NULL,
    "lonE7" INTEGER NOT NULL,
    "accuracyDm" INTEGER NOT NULL,
    "altDm" INTEGER,
    "motion" "Motion",
    "source" "PlaceSource",
    "moving" BOOLEAN,
    "steps" INTEGER,
    "stillFrom" TIMESTAMP(3),
    "stillTo" TIMESTAMP(3),
    "ownerId" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackPoint_pkey" PRIMARY KEY ("id", "at")
) PARTITION BY RANGE ("at");

CREATE UNIQUE INDEX "TrackPoint_deviceId_at_kind_key" ON "TrackPoint"("deviceId", "at", "kind");

CREATE INDEX "TrackPoint_deviceId_kind_at_idx" ON "TrackPoint"("deviceId", "kind", "at");

ALTER TABLE "TrackPoint" ADD CONSTRAINT "TrackPoint_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT ensure_month_partition('TrackPoint', month)
  FROM generate_series(date_trunc('month', now() AT TIME ZONE 'UTC'),
                       date_trunc('month', now() AT TIME ZONE 'UTC') + INTERVAL '1 month', INTERVAL '1 month') AS month;
