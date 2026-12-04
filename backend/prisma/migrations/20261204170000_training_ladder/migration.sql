-- The int8 rows a chain's PTQ step wrote, and each worker's deployed models, for the model-centric training page (KEHOACH 10.9).
ALTER TABLE "Chain" ADD COLUMN     "ladder" JSONB;

ALTER TABLE "Job" ADD COLUMN     "makesLadder" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Worker" ADD COLUMN     "models" JSONB NOT NULL DEFAULT '{}';
