-- Every up/sensors report of a board taken in, for its 24 h series on the board page (KEHOACH 10.5, 10.6).
-- CreateTable
CREATE TABLE "SensorReading" (
    "id" BIGSERIAL NOT NULL,
    "deviceId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "hasFix" BOOLEAN,
    "latE7" INTEGER,
    "lonE7" INTEGER,
    "satellites" INTEGER,
    "inView" INTEGER,
    "hdopE1" INTEGER,
    "antennaOpen" BOOLEAN,
    "irActive" BOOLEAN,
    "irHits" BIGINT,
    "accelMg" INTEGER[],
    "gyroDpsE1" INTEGER[],
    "tempCE1" INTEGER,
    "adcMv" INTEGER[],

    CONSTRAINT "SensorReading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SensorReading_deviceId_at_idx" ON "SensorReading"("deviceId", "at");

-- AddForeignKey
ALTER TABLE "SensorReading" ADD CONSTRAINT "SensorReading_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;
