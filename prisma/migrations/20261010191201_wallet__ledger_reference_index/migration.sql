-- depends-on: 20261010191200_wallet__ledger_contract_expand
-- Alone in its migration, so it is built without blocking a write to the ledger.
CREATE INDEX CONCURRENTLY "wallet_ledger_entries_reference_type_reference_id_idx" ON "wallet_ledger_entries" ("reference_type", "reference_id");
