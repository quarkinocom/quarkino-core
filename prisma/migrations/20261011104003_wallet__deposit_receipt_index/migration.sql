-- depends-on: 20261011104002_wallet__deposit_payload_index
-- Alone in its migration, so it is built without blocking a write to the deposits.
CREATE UNIQUE INDEX CONCURRENTLY "wallet_deposits_receipt_hash_key" ON "wallet_deposits" ("receipt_hash");
