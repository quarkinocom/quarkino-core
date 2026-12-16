-- depends-on: 20261011104005_wallet__deposit_product_fk_valid
-- When the store last answered a re-check of this purchase (M80 T80.13).
-- Nullable, with no default: no row is rewritten.
ALTER TABLE "wallet_deposits" ADD COLUMN     "refund_checked_at" TIMESTAMP(3);
