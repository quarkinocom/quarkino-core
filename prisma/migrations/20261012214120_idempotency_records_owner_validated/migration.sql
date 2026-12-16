-- M81 T81.13: the two constraints of 20261012214100_idempotency_records_client_owner,
-- validated. `VALIDATE CONSTRAINT` reads the table without blocking a write to it.
ALTER TABLE "idempotency_records" VALIDATE CONSTRAINT "idempotency_records_client_id_fkey";
ALTER TABLE "idempotency_records" VALIDATE CONSTRAINT "idempotency_records_one_owner_check";
