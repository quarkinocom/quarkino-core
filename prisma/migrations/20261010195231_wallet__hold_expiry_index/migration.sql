-- depends-on: 20261010195230_wallet__hold_expiry
-- Alone in its migration, so it is built without blocking a write to the holds.
CREATE INDEX CONCURRENTLY "wallet_holds_status_expires_at_idx" ON "wallet_holds" ("status", "expires_at");
