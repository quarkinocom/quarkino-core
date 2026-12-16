-- depends-on: 20261010202225_wallet__ledger_entry_code_index
-- What a statement is read by (M80 T80.4): a wallet's entries in the order
-- they were written. Alone in its migration, so it is built without blocking
-- a write to the ledger.
CREATE INDEX CONCURRENTLY "wallet_ledger_entries_wallet_id_code_idx" ON "wallet_ledger_entries" ("wallet_id", "code");
