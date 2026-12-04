-- DropIndex
DROP INDEX "AuditLog_ts_idx";

-- CreateIndex
CREATE INDEX "AuditLog_ts_id_idx" ON "AuditLog"("ts", "id");
