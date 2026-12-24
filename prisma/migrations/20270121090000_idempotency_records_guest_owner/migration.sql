-- A guest owner for an Idempotency-Key, on a route that takes one (the checkout).
-- The hash of the guest's cart token, never the token itself.
ALTER TABLE "idempotency_records" ADD COLUMN "guest_key_hash" TEXT;

-- Exactly one owner of three, where it was one of two. Dropped and added again
-- under the same name, NOT VALID, so the add takes no scan of the table; the
-- third migration validates it.
ALTER TABLE "idempotency_records" DROP CONSTRAINT "idempotency_records_one_owner_check";
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_one_owner_check" CHECK (num_nonnulls("user_id", "client_id", "guest_key_hash") = 1) NOT VALID;
