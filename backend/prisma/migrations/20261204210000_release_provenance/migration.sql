-- Releases come from machines: who sent each one, from which commit and training chain, and a chain's release step (KEHOACH 10.5, 10.10).
ALTER TABLE "Release" ADD COLUMN     "chainId" TEXT,
ADD COLUMN     "commit" TEXT,
ADD COLUMN     "machine" TEXT,
ADD COLUMN     "run" TEXT;

ALTER TABLE "Job" ADD COLUMN     "makesRelease" BOOLEAN NOT NULL DEFAULT false;

-- One file per target rather than per table: two boards may run byte-identical images.
DROP INDEX "Release_sha256_key";

CREATE UNIQUE INDEX "Release_kind_chip_board_sha256_key" ON "Release"("kind", "chip", "board", "sha256");

CREATE INDEX "Release_chainId_idx" ON "Release"("chainId");

CREATE TABLE "ChainRelease" (
    "chainId" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChainRelease_pkey" PRIMARY KEY ("chainId","releaseId")
);

CREATE INDEX "ChainRelease_releaseId_idx" ON "ChainRelease"("releaseId");

ALTER TABLE "Release" ADD CONSTRAINT "Release_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "Chain"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ChainRelease" ADD CONSTRAINT "ChainRelease_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "Chain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ChainRelease" ADD CONSTRAINT "ChainRelease_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE CASCADE ON UPDATE CASCADE;
