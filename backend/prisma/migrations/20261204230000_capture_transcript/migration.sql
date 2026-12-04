-- A note's words timed to the millisecond, as contracts/schema/transcript.schema.json lays them out (KEHOACH 10.8).
ALTER TABLE "Capture" ADD COLUMN     "transcript" JSONB;
