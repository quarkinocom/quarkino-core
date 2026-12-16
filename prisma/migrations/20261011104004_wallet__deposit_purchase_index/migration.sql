-- depends-on: 20261011104003_wallet__deposit_receipt_index
-- Alone in its migration, so it is built without blocking a write to the deposits.
CREATE INDEX CONCURRENTLY "wallet_deposits_receipt_provider_key_provider_purchase_id_idx" ON "wallet_deposits" ("receipt_provider_key", "provider_purchase_id");
