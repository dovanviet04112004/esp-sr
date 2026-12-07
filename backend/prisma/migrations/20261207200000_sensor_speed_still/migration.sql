-- Board C's own speed over ground and how long it has held its place, as up/sensors carries them (KEHOACH 3.19).

ALTER TABLE "SensorReading" ADD COLUMN "speedCmS" INTEGER,
ADD COLUMN "stillS" INTEGER;
