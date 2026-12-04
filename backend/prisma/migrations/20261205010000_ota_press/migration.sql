-- An Update press carried on step by step until the board runs the newest of each kind (KEHOACH 10.10).
ALTER TABLE "Device" ADD COLUMN     "otaNextReleaseId" TEXT,
ADD COLUMN     "otaPressedAt" TIMESTAMP(3),
ADD COLUMN     "otaPressedById" TEXT;
