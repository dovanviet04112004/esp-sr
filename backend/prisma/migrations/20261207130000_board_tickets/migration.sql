-- A board's own broker ticket (KEHOACH 10.6): the api keeps only its sha256 and the times around it.

ALTER TABLE "Device" ADD COLUMN "ticketHash" TEXT,
ADD COLUMN "prevTicketHash" TEXT,
ADD COLUMN "ticketIssuedAt" TIMESTAMP(3),
ADD COLUMN "ticketExpiresAt" TIMESTAMP(3),
ADD COLUMN "ticketUsedAt" TIMESTAMP(3);
