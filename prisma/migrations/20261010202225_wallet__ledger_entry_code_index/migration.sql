-- depends-on: 20261010202224_wallet__ledger_entry_code
-- Alone in its migration, so it is built without blocking a write to the ledger.
CREATE UNIQUE INDEX CONCURRENTLY "wallet_ledger_entries_code_key" ON "wallet_ledger_entries" ("code");
