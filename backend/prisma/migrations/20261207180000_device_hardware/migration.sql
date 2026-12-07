-- A board's parts, pins and which drivers came up, as up/hardware last told it (KEHOACH 10.6).

ALTER TABLE "DeviceSnapshot" ADD COLUMN "hardware" JSONB,
ADD COLUMN "hardwareAt" TIMESTAMP(3);
