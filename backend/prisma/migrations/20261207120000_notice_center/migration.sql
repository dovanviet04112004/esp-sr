-- One notification system of built-in kinds (KEHOACH 10.11): news and shared work items, per-kind preferences.

CREATE TYPE "NoticeItemState" AS ENUM ('OPEN', 'DONE', 'CLEARED', 'EXPIRED');
CREATE TYPE "NoticeOutcome" AS ENUM ('COMPLETED', 'ACCEPTED', 'RESOLVED');
CREATE TYPE "NoticeSubject" AS ENUM ('DEVICE', 'WORK', 'QUEUE', 'JOB', 'CHAIN', 'USER', 'SYSTEM');
CREATE TYPE "NoticeChannel" AS ENUM ('IN_APP');

-- A row of a reminder rule has no built-in kind to become, so one left stops the migration at this cast.
ALTER TYPE "NoticeKind" RENAME TO "NoticeKind_old";
CREATE TYPE "NoticeKind" AS ENUM ('BOARD_OFFLINE', 'BOARD_CARD', 'BOARD_GPS', 'BOARD_RAM_LOW', 'BOARD_RESET', 'BOARD_UPDATE',
  'UPDATE_FAILED', 'BOARD_PENDING', 'BOARD_CLAIMED', 'CAPTURE_STUCK', 'SAMPLE_REQUEST', 'SAMPLE_AGAIN', 'SAMPLES_WAITING',
  'JOB_DONE', 'JOB_FAILED', 'SYSTEM_ALERT', 'ACCOUNT_LOCKED');
ALTER TABLE "Notification" ALTER COLUMN "kind" TYPE "NoticeKind" USING ("kind"::text::"NoticeKind");
DROP TYPE "NoticeKind_old";

ALTER TYPE "NoticeLevel" RENAME TO "NoticeLevel_old";
CREATE TYPE "NoticeLevel" AS ENUM ('INFO', 'ACTION', 'WARNING', 'CRITICAL');

CREATE TABLE "NoticeItem" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" "NoticeKind" NOT NULL,
    "subjectType" "NoticeSubject" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "deviceId" TEXT,
    "level" "NoticeLevel" NOT NULL,
    "state" "NoticeItemState" NOT NULL DEFAULT 'OPEN',
    "outcome" "NoticeOutcome",
    "actorId" TEXT,
    "facts" JSONB NOT NULL DEFAULT '{}',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "NoticeItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "NoticeItem_closed_check" CHECK (("closedAt" IS NULL) = ("state" = 'OPEN'))
);

CREATE TABLE "NotificationPreference" (
    "userId" TEXT NOT NULL,
    "kind" "NoticeKind" NOT NULL,
    "channel" "NoticeChannel" NOT NULL,
    "on" BOOLEAN NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId", "kind", "channel")
);

ALTER TABLE "Notification" ADD COLUMN "itemId" TEXT,
ADD COLUMN "subjectType" "NoticeSubject",
ADD COLUMN "subjectId" TEXT,
ADD COLUMN "dedupKey" TEXT,
ADD COLUMN "facts" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "archivedAt" TIMESTAMP(3),
ADD COLUMN "leftAt" TIMESTAMP(3),
ADD COLUMN "remindCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "raisedAt" TIMESTAMP(3);

-- Every row keeps what it said, under a key of its own id.
UPDATE "Notification"
   SET "facts" = "detail",
       "raisedAt" = "createdAt",
       "subjectType" = CASE WHEN "deviceId" IS NULL THEN NULL ELSE 'DEVICE'::"NoticeSubject" END,
       "subjectId" = "deviceId",
       "dedupKey" = lower(replace("kind"::text, '_', '-')) || ':row:' || "id";

-- A board's open recording work becomes its owner's work item, with the counts the newest request about it carried.
WITH work AS (
  SELECT DISTINCT ON (w."deviceId") w."id", w."deviceId", w."openedAt"
    FROM "BoardWork" w
    JOIN "Device" d ON d."deviceId" = w."deviceId"
   WHERE w."closedAt" IS NULL AND d."ownerId" IS NOT NULL
   ORDER BY w."deviceId", w."openedAt" DESC
)
INSERT INTO "NoticeItem" ("id", "key", "kind", "subjectType", "subjectId", "deviceId", "level", "facts", "openedAt")
SELECT gen_random_uuid()::text, 'sample-request:' || work."id", 'SAMPLE_REQUEST', 'WORK', work."id", work."deviceId", 'ACTION',
       COALESCE((SELECT n."detail" FROM "Notification" n
                  WHERE n."kind" = 'SAMPLE_REQUEST' AND n."deviceId" = work."deviceId"
                  ORDER BY n."createdAt" DESC LIMIT 1), '{}'::jsonb),
       work."openedAt"
  FROM work;

-- The owner's newest request about that board is their row of the item; older ones stay news.
UPDATE "Notification" n
   SET "itemId" = i."id", "dedupKey" = i."key", "subjectType" = 'WORK', "subjectId" = i."subjectId"
  FROM "NoticeItem" i
  JOIN "Device" d ON d."deviceId" = i."deviceId"
 WHERE n."id" = (SELECT m."id" FROM "Notification" m
                  WHERE m."kind" = 'SAMPLE_REQUEST' AND m."deviceId" = i."deviceId" AND m."userId" = d."ownerId"
                  ORDER BY m."createdAt" DESC LIMIT 1);

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_ruleId_fkey";
DROP INDEX "Notification_userId_createdAt_id_idx";
DROP INDEX "Notification_userId_readAt_idx";
ALTER TABLE "Notification" DROP COLUMN "level",
DROP COLUMN "detail",
DROP COLUMN "doneAt",
DROP COLUMN "ruleId",
ALTER COLUMN "dedupKey" SET NOT NULL,
ALTER COLUMN "raisedAt" SET NOT NULL,
ALTER COLUMN "raisedAt" SET DEFAULT CURRENT_TIMESTAMP;
DROP TYPE "NoticeLevel_old";

-- A row about a board no longer in the registry keeps its words and loses the link the new key would refuse.
UPDATE "Notification" n SET "deviceId" = NULL, "subjectType" = NULL, "subjectId" = NULL
 WHERE n."deviceId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Device" d WHERE d."deviceId" = n."deviceId");

CREATE UNIQUE INDEX "NoticeItem_key_key" ON "NoticeItem"("key");
CREATE INDEX "NoticeItem_state_kind_idx" ON "NoticeItem"("state", "kind");
CREATE INDEX "NoticeItem_deviceId_state_idx" ON "NoticeItem"("deviceId", "state");
CREATE UNIQUE INDEX "Notification_userId_dedupKey_key" ON "Notification"("userId", "dedupKey");
CREATE INDEX "Notification_userId_raisedAt_id_idx" ON "Notification"("userId", "raisedAt", "id");
CREATE INDEX "Notification_itemId_idx" ON "Notification"("itemId");
CREATE INDEX "Notification_deviceId_idx" ON "Notification"("deviceId");
-- The bell's count, the question asked most (KEHOACH 10.11).
CREATE INDEX "Notification_unread_idx" ON "Notification"("userId") WHERE "readAt" IS NULL AND "archivedAt" IS NULL AND "leftAt" IS NULL;

ALTER TABLE "NoticeItem" ADD CONSTRAINT "NoticeItem_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "NoticeItem" ADD CONSTRAINT "NoticeItem_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "NoticeItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
