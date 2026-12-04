-- A firmware floor belongs to every image a firmware runs, the vision image as much as the speech models (KEHOACH 10.10).
ALTER TABLE "Release" DROP CONSTRAINT "Release_min_fw_models_only";

ALTER TABLE "Release" ADD CONSTRAINT "Release_min_fw_images_only" CHECK ("minFwVersion" IS NULL OR "kind" <> 'FIRMWARE');
