-- M81 T81.13: an `Idempotency-Key` record is a person's or a service client's.
-- A nullable column with no default and a dropped NOT NULL: no row is
-- rewritten. Both constraints are added NOT VALID, so neither reads the table
-- under its lock; the next migration but one validates them.
--
-- The check is the rule the store relies on: exactly one owner. Every
-- existing row has a `user_id` and no `client_id`, and passes it.
ALTER TABLE "idempotency_records" ADD COLUMN     "client_id" TEXT,
ALTER COLUMN "user_id" DROP NOT NULL;

ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "service_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_one_owner_check" CHECK (("user_id" IS NULL) <> ("client_id" IS NULL)) NOT VALID;
