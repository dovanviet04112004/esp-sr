-- CreateEnum
CREATE TYPE "BoardFileKind" AS ENUM ('NAV', 'TRACK');

-- CreateTable
CREATE TABLE "BoardFile" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "ownerId" TEXT,
    "boot" BIGINT NOT NULL,
    "fileSeq" BIGINT NOT NULL,
    "kind" "BoardFileKind" NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardFile_deviceId_sha256_key" ON "BoardFile"("deviceId", "sha256");

-- CreateIndex
CREATE INDEX "BoardFile_deviceId_kind_receivedAt_id_idx" ON "BoardFile"("deviceId", "kind", "receivedAt", "id");

-- AddForeignKey
ALTER TABLE "BoardFile" ADD CONSTRAINT "BoardFile_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("deviceId") ON DELETE CASCADE ON UPDATE CASCADE;
