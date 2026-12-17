-- A set sent while some of its lines still wait for a clip is held here until the last one is spoken (KEHOACH 10.17).
ALTER TABLE "Device" ADD COLUMN "setQueuedAt" TIMESTAMP(3), ADD COLUMN "setQueuedById" TEXT;

CREATE INDEX "Device_setQueuedAt_idx" ON "Device"("setQueuedAt");
