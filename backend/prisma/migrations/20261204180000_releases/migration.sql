-- Firmware and models images put up for OTA (KEHOACH 10.5, 10.10).
CREATE TYPE "ReleaseKind" AS ENUM ('FIRMWARE', 'MODELS');

CREATE TABLE "Release" (
    "id" TEXT NOT NULL,
    "kind" "ReleaseKind" NOT NULL,
    "chip" TEXT NOT NULL,
    "board" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "minFwVersion" TEXT,
    "contents" JSONB NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Release_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Release_objectKey_key" ON "Release"("objectKey");
CREATE UNIQUE INDEX "Release_sha256_key" ON "Release"("sha256");
CREATE UNIQUE INDEX "Release_kind_chip_board_version_key" ON "Release"("kind", "chip", "board", "version");
CREATE INDEX "Release_createdAt_id_idx" ON "Release"("createdAt", "id");

ALTER TABLE "Release" ADD CONSTRAINT "Release_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A firmware is the floor a models image names, never a floor of its own.
ALTER TABLE "Release" ADD CONSTRAINT "Release_min_fw_models_only" CHECK ("minFwVersion" IS NULL OR "kind" = 'MODELS');
