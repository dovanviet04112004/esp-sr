-- AlterTable
ALTER TABLE "Device" ADD COLUMN     "commandSetId" TEXT,
ADD COLUMN     "commandsRefusal" TEXT,
ADD COLUMN     "commandsSentAt" TIMESTAMP(3),
ADD COLUMN     "commandsVersion" INTEGER;

-- CreateTable
CREATE TABLE "CommandSet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommandSet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommandSetItem" (
    "setId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "commandId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "response" TEXT,

    CONSTRAINT "CommandSetItem_pkey" PRIMARY KEY ("setId","position")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommandSet_name_key" ON "CommandSet"("name");

-- CreateIndex
CREATE UNIQUE INDEX "CommandSetItem_setId_commandId_key" ON "CommandSetItem"("setId", "commandId");

-- CreateIndex
CREATE INDEX "Device_commandSetId_idx" ON "Device"("commandSetId");

-- AddForeignKey
ALTER TABLE "Device" ADD CONSTRAINT "Device_commandSetId_fkey" FOREIGN KEY ("commandSetId") REFERENCES "CommandSet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandSetItem" ADD CONSTRAINT "CommandSetItem_setId_fkey" FOREIGN KEY ("setId") REFERENCES "CommandSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
