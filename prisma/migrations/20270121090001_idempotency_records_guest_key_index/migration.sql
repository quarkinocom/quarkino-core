-- One record per guest and key, as there is one per person and per client.
-- Built without blocking a write, alone in its migration.
CREATE UNIQUE INDEX CONCURRENTLY "idempotency_records_guest_key_hash_key_key" ON "idempotency_records"("guest_key_hash", "key");
