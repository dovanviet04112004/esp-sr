-- One press of a board's button begins "Việc khác" (KEHOACH 3.22), so every set of kinds of work holds it; a set that gains
-- it here reads as edited, so its boards show as behind.
WITH lacking AS (
  INSERT INTO "CommandSetActivity" ("setId", "activityId")
  SELECT s."id", a."id" FROM "CommandSet" s, "Activity" a WHERE s."kind" = 'ACTIVITIES' AND a."key" = 'viec_khac'
  ON CONFLICT DO NOTHING
  RETURNING "setId"
)
UPDATE "CommandSet" SET "updatedAt" = CURRENT_TIMESTAMP WHERE "id" IN (SELECT "setId" FROM lacking);
