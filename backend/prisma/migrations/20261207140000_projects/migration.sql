-- Product lines (KEHOACH 10.6): firmware names its project in up/status, and a board taken in gets the project's defaults.

CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "board" TEXT,
    "chip" TEXT,
    "commandSetId" TEXT,
    "volumePercent" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Project_key_key" ON "Project"("key");
CREATE INDEX "Project_commandSetId_idx" ON "Project"("commandSetId");

ALTER TABLE "Device" ADD COLUMN "projectId" TEXT;
CREATE INDEX "Device_projectId_idx" ON "Device"("projectId");

ALTER TABLE "Project" ADD CONSTRAINT "Project_commandSetId_fkey" FOREIGN KEY ("commandSetId") REFERENCES "CommandSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Device" ADD CONSTRAINT "Device_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
