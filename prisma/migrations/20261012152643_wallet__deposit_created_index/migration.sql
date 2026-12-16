-- depends-on: 20261012152623_wallet__deposit_history_columns
-- Alone in its migration, so it is built without blocking a write to the deposits.
CREATE INDEX CONCURRENTLY "wallet_deposits_created_at_id_idx" ON "wallet_deposits" ("created_at", "id");
