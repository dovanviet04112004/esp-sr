-- CreateTable
CREATE TABLE "DetectPackage" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "unpackedBytes" BIGINT NOT NULL,
    "classes" TEXT[],
    "images" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DetectPackage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DetectPackage_name_key" ON "DetectPackage"("name");

-- CreateIndex
CREATE INDEX "DetectPackage_createdAt_id_idx" ON "DetectPackage"("createdAt", "id");

-- AddForeignKey
ALTER TABLE "DetectPackage" ADD CONSTRAINT "DetectPackage_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
