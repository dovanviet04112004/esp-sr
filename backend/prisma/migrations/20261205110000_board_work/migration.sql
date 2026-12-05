-- Board recording is work sent down to the board's own page (KEHOACH 10.7): a take is a planned slot, no longer a press.
-- AlterEnum
ALTER TYPE "BoardTakeState" RENAME VALUE 'ASKED' TO 'PLANNED';
ALTER TABLE "BoardTake" ALTER COLUMN "state" SET DEFAULT 'PLANNED';

-- AlterTable
ALTER TABLE "BoardTake" DROP CONSTRAINT "BoardTake_askedById_fkey";
ALTER TABLE "BoardTake" DROP COLUMN "askedById";
ALTER TABLE "BoardTake" RENAME COLUMN "askedAt" TO "plannedAt";
ALTER INDEX "BoardTake_sessionId_askedAt_idx" RENAME TO "BoardTake_sessionId_plannedAt_idx";

-- AlterEnum
ALTER TYPE "NoticeKind" ADD VALUE 'SAMPLE_REQUEST';

-- AlterTable
ALTER TABLE "Device" ADD COLUMN "ip" TEXT,
ADD COLUMN "webPin" TEXT,
ADD COLUMN "webPinSent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "planVersion" INTEGER NOT NULL DEFAULT 0;
