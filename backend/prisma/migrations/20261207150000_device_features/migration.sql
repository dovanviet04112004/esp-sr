-- What a board can do, as it reports it in up/status (KEHOACH 10.6); empty means firmware older than the list.

ALTER TABLE "Device" ADD COLUMN "features" TEXT[] DEFAULT ARRAY[]::TEXT[];
