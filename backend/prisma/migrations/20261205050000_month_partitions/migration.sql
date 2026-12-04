-- Telemetry, DeviceEvent and SensorReading split by UTC month of their time column, one partition <table>_pYYYYMM each
-- (KEHOACH 10.5); the rows move over and the flat tables go.

-- The partition of parent holding the month of at, made when missing; whether it was made. Two api processes may ask
-- at once, so the one that loses the race answers false instead of failing.
CREATE FUNCTION ensure_month_partition(parent TEXT, at TIMESTAMP(3)) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
DECLARE
  first TIMESTAMP(3) := date_trunc('month', at);
  part TEXT := parent || '_p' || to_char(date_trunc('month', at), 'YYYYMM');
BEGIN
  IF to_regclass(format('%I', part)) IS NOT NULL THEN
    RETURN FALSE;
  END IF;
  EXECUTE format('CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)', part, parent, first, first + INTERVAL '1 month');
  RETURN TRUE;
EXCEPTION WHEN duplicate_table THEN
  RETURN FALSE;
END $$;

-- Every partition of parent whose month ended at or before cutoff, dropped whole; how many.
CREATE FUNCTION drop_months_before(parent TEXT, cutoff TIMESTAMP(3)) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  part TEXT;
  dropped INTEGER := 0;
BEGIN
  FOR part IN
    SELECT c.relname::TEXT FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = to_regclass(format('%I', parent))
       AND c.relname::TEXT ~ ('^' || parent || '_p[0-9]{6}$')
       AND to_date(right(c.relname::TEXT, 6), 'YYYYMM') + INTERVAL '1 month' <= cutoff
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS %I', part);
    dropped := dropped + 1;
  END LOOP;
  RETURN dropped;
END $$;

-- Telemetry
ALTER TABLE "Telemetry" RENAME TO "Telemetry_flat";
ALTER TABLE "Telemetry_flat" RENAME CONSTRAINT "Telemetry_pkey" TO "Telemetry_flat_pkey";
ALTER TABLE "Telemetry_flat" RENAME CONSTRAINT "Telemetry_deviceId_fkey" TO "Telemetry_flat_deviceId_fkey";

CREATE TABLE "Telemetry" (
    "deviceId" TEXT NOT NULL,
    "minute" TIMESTAMP(3) NOT NULL,
    "samples" INTEGER NOT NULL,
    "voicedSamples" INTEGER NOT NULL,
    "levelDbfsSum" INTEGER NOT NULL,
    "levelDbfsPeak" INTEGER NOT NULL,
    "gainDbSum" INTEGER NOT NULL,

    CONSTRAINT "Telemetry_pkey" PRIMARY KEY ("deviceId", "minute")
) PARTITION BY RANGE ("minute");

ALTER TABLE "Telemetry" ADD CONSTRAINT "Telemetry_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT ensure_month_partition('Telemetry', month)
  FROM generate_series(date_trunc('month', LEAST((SELECT min("minute") FROM "Telemetry_flat"), now() AT TIME ZONE 'UTC')),
                       date_trunc('month', now() AT TIME ZONE 'UTC') + INTERVAL '1 month', INTERVAL '1 month') AS month;

INSERT INTO "Telemetry" ("deviceId", "minute", "samples", "voicedSamples", "levelDbfsSum", "levelDbfsPeak", "gainDbSum")
SELECT "deviceId", "minute", "samples", "voicedSamples", "levelDbfsSum", "levelDbfsPeak", "gainDbSum" FROM "Telemetry_flat";

DROP TABLE "Telemetry_flat";

-- DeviceEvent: its id keeps counting from the same sequence.
ALTER TABLE "DeviceEvent" RENAME TO "DeviceEvent_flat";
ALTER TABLE "DeviceEvent_flat" RENAME CONSTRAINT "DeviceEvent_pkey" TO "DeviceEvent_flat_pkey";
ALTER TABLE "DeviceEvent_flat" RENAME CONSTRAINT "DeviceEvent_deviceId_fkey" TO "DeviceEvent_flat_deviceId_fkey";
ALTER INDEX "DeviceEvent_deviceId_receivedAt_idx" RENAME TO "DeviceEvent_flat_deviceId_receivedAt_idx";
ALTER SEQUENCE "DeviceEvent_id_seq" OWNED BY NONE;

CREATE TABLE "DeviceEvent" (
    "id" BIGINT NOT NULL DEFAULT nextval('"DeviceEvent_id_seq"'),
    "deviceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "commandId" TEXT,
    "speakerId" TEXT,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceEvent_pkey" PRIMARY KEY ("id", "receivedAt")
) PARTITION BY RANGE ("receivedAt");

ALTER SEQUENCE "DeviceEvent_id_seq" OWNED BY "DeviceEvent"."id";

CREATE INDEX "DeviceEvent_deviceId_receivedAt_idx" ON "DeviceEvent"("deviceId", "receivedAt");

ALTER TABLE "DeviceEvent" ADD CONSTRAINT "DeviceEvent_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT ensure_month_partition('DeviceEvent', month)
  FROM generate_series(date_trunc('month', LEAST((SELECT min("receivedAt") FROM "DeviceEvent_flat"), now() AT TIME ZONE 'UTC')),
                       date_trunc('month', now() AT TIME ZONE 'UTC') + INTERVAL '1 month', INTERVAL '1 month') AS month;

INSERT INTO "DeviceEvent" ("id", "deviceId", "seq", "kind", "commandId", "speakerId", "payload", "receivedAt")
SELECT "id", "deviceId", "seq", "kind", "commandId", "speakerId", "payload", "receivedAt" FROM "DeviceEvent_flat";

DROP TABLE "DeviceEvent_flat";

-- SensorReading: its id keeps counting from the same sequence.
ALTER TABLE "SensorReading" RENAME TO "SensorReading_flat";
ALTER TABLE "SensorReading_flat" RENAME CONSTRAINT "SensorReading_pkey" TO "SensorReading_flat_pkey";
ALTER TABLE "SensorReading_flat" RENAME CONSTRAINT "SensorReading_deviceId_fkey" TO "SensorReading_flat_deviceId_fkey";
ALTER INDEX "SensorReading_deviceId_at_idx" RENAME TO "SensorReading_flat_deviceId_at_idx";
ALTER SEQUENCE "SensorReading_id_seq" OWNED BY NONE;

CREATE TABLE "SensorReading" (
    "id" BIGINT NOT NULL DEFAULT nextval('"SensorReading_id_seq"'),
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

    CONSTRAINT "SensorReading_pkey" PRIMARY KEY ("id", "at")
) PARTITION BY RANGE ("at");

ALTER SEQUENCE "SensorReading_id_seq" OWNED BY "SensorReading"."id";

CREATE INDEX "SensorReading_deviceId_at_idx" ON "SensorReading"("deviceId", "at");

ALTER TABLE "SensorReading" ADD CONSTRAINT "SensorReading_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT ensure_month_partition('SensorReading', month)
  FROM generate_series(date_trunc('month', LEAST((SELECT min("at") FROM "SensorReading_flat"), now() AT TIME ZONE 'UTC')),
                       date_trunc('month', now() AT TIME ZONE 'UTC') + INTERVAL '1 month', INTERVAL '1 month') AS month;

INSERT INTO "SensorReading" ("id", "deviceId", "at", "hasFix", "latE7", "lonE7", "satellites", "inView", "hdopE1", "antennaOpen",
                             "irActive", "irHits", "accelMg", "gyroDpsE1", "tempCE1", "adcMv")
SELECT "id", "deviceId", "at", "hasFix", "latE7", "lonE7", "satellites", "inView", "hdopE1", "antennaOpen",
       "irActive", "irHits", "accelMg", "gyroDpsE1", "tempCE1", "adcMv" FROM "SensorReading_flat";

DROP TABLE "SensorReading_flat";
