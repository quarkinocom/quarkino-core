-- depends-on: 20261010191202_wallet__hold_reference_index
-- The entry that left each wallet's balance (M80 T80.3), so a write can check
-- the stored balance against one row instead of summing the wallet's ledger.
-- Expand only: one nullable column, which the release before this one neither
-- reads nor sets.

ALTER TABLE "wallets" ADD COLUMN "last_entry_id" TEXT;

-- The last entry of each wallet, in the order the running balance was filled:
-- by the time it was written, the id breaking a tie inside one instant.
UPDATE "wallets" AS wallet
   SET "last_entry_id" = latest."id"
  FROM (
        SELECT DISTINCT ON ("wallet_id") "wallet_id", "id"
          FROM "wallet_ledger_entries"
         ORDER BY "wallet_id", "created_at" DESC, "id" DESC
       ) AS latest
 WHERE latest."wallet_id" = wallet."id"
   AND wallet."last_entry_id" IS NULL;

ANALYZE "wallets";
