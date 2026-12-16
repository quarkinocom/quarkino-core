-- M81 T81.17: a broadcast's counts by status, and its failures by cursor.
-- Built without blocking a write to the deliveries, alone in its migration.
CREATE INDEX CONCURRENTLY "notification_deliveries_broadcast_id_status_id_idx" ON "notification_deliveries"("broadcast_id", "status", "id");
