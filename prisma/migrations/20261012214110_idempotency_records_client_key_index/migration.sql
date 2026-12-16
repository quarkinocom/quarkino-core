-- M81 T81.13: one record per service client and key, as there is one per
-- person and key. Built without blocking a write, alone in its migration.
CREATE UNIQUE INDEX CONCURRENTLY "idempotency_records_client_id_key_key" ON "idempotency_records"("client_id", "key");
