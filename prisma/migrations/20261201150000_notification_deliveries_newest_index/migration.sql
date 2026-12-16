-- Alone in its migration, so it is built without blocking a write to the log.
CREATE INDEX CONCURRENTLY "notification_deliveries_created_at_id_idx" ON "notification_deliveries" ("created_at", "id");
