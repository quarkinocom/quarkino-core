-- depends-on: 20261013055545_external_identities_unreachable_at
-- The gateway's own id of the charge that paid an attempt (review P3). Nullable
-- with no default, so no row is rewritten; every existing row has none.
ALTER TABLE "payment_transactions" ADD COLUMN     "provider_charge_id" TEXT;
