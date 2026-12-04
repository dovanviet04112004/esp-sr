-- An end user may have no email, so a phone signs them in; every account keeps one of the two (KEHOACH 10.5).
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "User" ADD COLUMN "phone" TEXT;
ALTER TABLE "User" ADD COLUMN "address" TEXT;
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");
ALTER TABLE "User" ADD CONSTRAINT "User_signs_in" CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL);
