-- Each record keeps the board's owner of the moment it came, and a USER sees only records that carry them, so handing a
-- board over neither shows the new owner the last one's history nor takes it from them (KEHOACH 10.7).
ALTER TABLE "Capture" ADD COLUMN "ownerId" TEXT;
ALTER TABLE "DeviceEvent" ADD COLUMN "ownerId" TEXT;
ALTER TABLE "SensorReading" ADD COLUMN "ownerId" TEXT;
ALTER TABLE "Telemetry" ADD COLUMN "ownerId" TEXT;

-- Records from before the column go to the board's owner now, the nearest guess there is.
UPDATE "Capture" r SET "ownerId" = d."ownerId" FROM "Device" d WHERE d."deviceId" = r."deviceId" AND d."ownerId" IS NOT NULL;
UPDATE "DeviceEvent" r SET "ownerId" = d."ownerId" FROM "Device" d WHERE d."deviceId" = r."deviceId" AND d."ownerId" IS NOT NULL;
UPDATE "SensorReading" r SET "ownerId" = d."ownerId" FROM "Device" d WHERE d."deviceId" = r."deviceId" AND d."ownerId" IS NOT NULL;
UPDATE "Telemetry" r SET "ownerId" = d."ownerId" FROM "Device" d WHERE d."deviceId" = r."deviceId" AND d."ownerId" IS NOT NULL;

CREATE INDEX "Capture_ownerId_listedAt_id_idx" ON "Capture"("ownerId", "listedAt", "id");

-- CreateTable
CREATE TABLE "DeviceOwnership" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "ownerId" TEXT,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceOwnership_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeviceOwnership_deviceId_since_idx" ON "DeviceOwnership"("deviceId", "since");

-- AddForeignKey
ALTER TABLE "DeviceOwnership" ADD CONSTRAINT "DeviceOwnership_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A board owned before the history began is taken as owned by them all along, as the backfill above.
INSERT INTO "DeviceOwnership" ("id", "deviceId", "ownerId", "since")
SELECT gen_random_uuid()::TEXT, d."deviceId", d."ownerId", TIMESTAMP '1970-01-01' FROM "Device" d WHERE d."ownerId" IS NOT NULL;
