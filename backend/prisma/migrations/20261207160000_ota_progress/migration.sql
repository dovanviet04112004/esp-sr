-- How far the recovery app got with an update, and since when the board sits in it (KEHOACH 7.6, 10.10).

ALTER TABLE "Device" ADD COLUMN "otaReportPct" INTEGER,
ADD COLUMN "otaRecoverySince" TIMESTAMP(3);
