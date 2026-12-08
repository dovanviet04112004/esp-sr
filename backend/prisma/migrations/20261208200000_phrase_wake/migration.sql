-- A look-alike belongs to the wake word it sounds like (KEHOACH 10.5).
ALTER TABLE "Phrase" ADD COLUMN "wakeId" TEXT;
CREATE INDEX "Phrase_wakeId_idx" ON "Phrase"("wakeId");
ALTER TABLE "Phrase" ADD CONSTRAINT "Phrase_wakeId_fkey" FOREIGN KEY ("wakeId") REFERENCES "Phrase"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- The look-alikes so far were written for "vừng ơi"; any other goes to the oldest wake phrase.
UPDATE "Phrase" n SET "wakeId" = w."id" FROM "Phrase" w
 WHERE n."kind" = 'WAKE_NEAR' AND w."kind" = 'WAKE' AND w."text" = 'vừng ơi';
UPDATE "Phrase" n SET "wakeId" = (SELECT w."id" FROM "Phrase" w WHERE w."kind" = 'WAKE' ORDER BY w."createdAt", w."id" LIMIT 1)
 WHERE n."kind" = 'WAKE_NEAR' AND n."wakeId" IS NULL;
ALTER TABLE "Phrase" ADD CONSTRAINT "Phrase_wake_near_only" CHECK (("kind" = 'WAKE_NEAR') = ("wakeId" IS NOT NULL));

-- A dataset item keeps its phrase's kind and wake word, so a dataset counts what it gives each model (KEHOACH 10.9).
ALTER TABLE "DatasetItem" ADD COLUMN "kind" "PhraseKind";
ALTER TABLE "DatasetItem" ADD COLUMN "wakeId" TEXT;
CREATE INDEX "DatasetItem_datasetId_kind_wakeId_idx" ON "DatasetItem"("datasetId", "kind", "wakeId");
ALTER TABLE "DatasetItem" ADD CONSTRAINT "DatasetItem_wakeId_fkey" FOREIGN KEY ("wakeId") REFERENCES "Phrase"("id") ON DELETE SET NULL ON UPDATE CASCADE;
UPDATE "DatasetItem" i
   SET "kind" = p."kind",
       "wakeId" = CASE p."kind" WHEN 'WAKE' THEN p."id" WHEN 'WAKE_NEAR' THEN p."wakeId" END
  FROM "Sample" s JOIN "Phrase" p ON p."id" = s."phraseId"
 WHERE s."id" = i."sampleId";
