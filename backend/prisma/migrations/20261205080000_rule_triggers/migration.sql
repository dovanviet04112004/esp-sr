-- The heartbeat, OTA and stuck-capture triggers of reminder rules (KEHOACH 10.11).

ALTER TYPE "RuleTrigger" ADD VALUE 'DROPS_ABOVE';
ALTER TYPE "RuleTrigger" ADD VALUE 'RAM_LOW';
ALTER TYPE "RuleTrigger" ADD VALUE 'RSSI_WEAK';
ALTER TYPE "RuleTrigger" ADD VALUE 'CAPTURE_STUCK';
ALTER TYPE "RuleTrigger" ADD VALUE 'OTA_FAILED';
