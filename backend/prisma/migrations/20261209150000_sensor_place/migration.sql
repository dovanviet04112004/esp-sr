-- The fused place of KEHOACH 3.20 beside the GPS fields: up/sensors carries it, a capture's record too.
CREATE TYPE "PlaceSource" AS ENUM ('FUSED', 'STEPS', 'GPS');
CREATE TYPE "Motion" AS ENUM ('STILL', 'STAND', 'WALK', 'RUN', 'RIDE', 'MOVE');

ALTER TABLE "SensorReading" ADD COLUMN "accuracyDm" INTEGER,
ADD COLUMN "placeSource" "PlaceSource",
ADD COLUMN "motion" "Motion",
ADD COLUMN "steps" INTEGER;

ALTER TABLE "Capture" ADD COLUMN "placeAccuracyDm" INTEGER;
