-- The speaker list a board reports on up/speakers, kept as it came (KEHOACH 10.6).
ALTER TABLE "DeviceSnapshot" ADD COLUMN "roster" JSONB;
ALTER TABLE "DeviceSnapshot" ADD COLUMN "rosterAt" TIMESTAMP(3);
