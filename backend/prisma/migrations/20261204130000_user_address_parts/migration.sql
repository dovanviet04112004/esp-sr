-- An address is a catalogue province and ward with one free line, all or none of the codes (KEHOACH 10.5).
ALTER TABLE "User" DROP COLUMN "address";
ALTER TABLE "User" ADD COLUMN "provinceCode" TEXT;
ALTER TABLE "User" ADD COLUMN "wardCode" TEXT;
ALTER TABLE "User" ADD COLUMN "addressLine" TEXT;
ALTER TABLE "User" ADD CONSTRAINT "User_address_whole" CHECK (("provinceCode" IS NULL) = ("wardCode" IS NULL) AND ("addressLine" IS NULL OR "wardCode" IS NOT NULL));
