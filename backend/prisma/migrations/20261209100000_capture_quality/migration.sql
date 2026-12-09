-- The check of a picture just taken, as its record carries it (KEHOACH 3.19), and the news that asks for another.
ALTER TYPE "NoticeKind" ADD VALUE 'CAPTURE_RETAKE';
ALTER TYPE "NoticeSubject" ADD VALUE 'CAPTURE';

ALTER TABLE "Capture" ADD COLUMN "qualityOk" BOOLEAN,
ADD COLUMN "quality" JSONB;

CREATE INDEX "Capture_qualityOk_listedAt_id_idx" ON "Capture"("qualityOk", "listedAt", "id");
