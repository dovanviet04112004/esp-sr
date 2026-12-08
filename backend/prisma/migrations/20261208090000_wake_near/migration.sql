-- A phrase that sounds like the wake word and must not wake the board, read once each in a work (KEHOACH 10.7).
ALTER TYPE "PhraseKind" ADD VALUE 'WAKE_NEAR' AFTER 'WAKE';

ALTER TABLE "BoardWork" ADD COLUMN "nearIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "RecordingSession" ADD COLUMN "nearIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
