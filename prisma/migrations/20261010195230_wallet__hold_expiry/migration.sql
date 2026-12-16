-- depends-on: 20261010194306_wallet__ledger_last_entry
-- When a hold is given back if nobody resolved it (M80 T80.3). Expand only:
-- one nullable column. A hold placed before this, and an order's, has none
-- and is never swept.
ALTER TABLE "wallet_holds" ADD COLUMN "expires_at" TIMESTAMP(3);
