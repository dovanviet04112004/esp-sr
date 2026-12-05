-- A board's Wi-Fi as up/wifi last told it, for the owner's Board settings card (KEHOACH 10.6).
ALTER TABLE "DeviceSnapshot" ADD COLUMN "wifi" JSONB,
ADD COLUMN "wifiAt" TIMESTAMP(3);
