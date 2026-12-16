-- depends-on: 20261013171910_payments__transaction_charge_id
-- One charge of a gateway pays one attempt (review P3). Alone in its migration,
-- so it is built without blocking a write to the payments. The column was added
-- empty by the migration before this one and NULLs are distinct, so no existing
-- row can collide; were two to (a charge id written by hand in between), the
-- build fails, leaves an INVALID index and settles nothing wrongly: see the
-- upgrade note `payment-charge-ids`.
CREATE UNIQUE INDEX CONCURRENTLY "payment_transactions_provider_key_provider_charge_id_key" ON "payment_transactions" ("provider_key", "provider_charge_id");
