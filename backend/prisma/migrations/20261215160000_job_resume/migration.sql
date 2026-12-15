-- The run a job saved part way before it was stopped (KEHOACH 10.9); whoever runs the job again goes on from it.
ALTER TABLE "Job" ADD COLUMN "resumeFrom" TEXT;
