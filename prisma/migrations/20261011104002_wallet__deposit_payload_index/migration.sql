-- depends-on: 20261011104001_wallet__top_up_products
-- Alone in its migration, so it is built without blocking a write to the deposits.
CREATE UNIQUE INDEX CONCURRENTLY "wallet_deposits_payload_key" ON "wallet_deposits" ("payload");
