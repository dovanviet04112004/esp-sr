-- The vision image as a third kind of release, and the vision version a camera board reports (KEHOACH 3.18, 10.10).
ALTER TYPE "ReleaseKind" ADD VALUE 'VISION';

ALTER TABLE "Device" ADD COLUMN     "visionVersion" TEXT;
