-- depends-on: 20261010191200_wallet__ledger_contract_expand
-- Alone in its migration, so it is built without blocking a write to the holds.
CREATE INDEX CONCURRENTLY "wallet_holds_reference_type_reference_id_idx" ON "wallet_holds" ("reference_type", "reference_id");
