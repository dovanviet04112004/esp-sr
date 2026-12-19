-- AlterTable
ALTER TABLE "VisionSwitch" ADD COLUMN "targetId" TEXT;

-- AddForeignKey
ALTER TABLE "VisionSwitch" ADD CONSTRAINT "VisionSwitch_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "CommandSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
