-- AlterTable
ALTER TABLE "RecordingSession" ADD COLUMN "lead" TEXT;

-- An enrolment opened for commands alone holds lines its board takes no voiceprint from: it opens afresh (KEHOACH 10.18).
UPDATE "RecordingSession" SET "closedAt" = now() WHERE "purpose" = 'ENROL' AND "closedAt" IS NULL;
