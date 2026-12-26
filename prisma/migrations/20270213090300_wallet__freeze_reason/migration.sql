-- depends-on: 00000000000000_baseline
-- Why a wallet is frozen, since when, and by whom or by which refunded top-up (#348).
-- A wallet frozen before this has none of the four: nobody recorded it.
ALTER TABLE "wallets"
  ADD COLUMN "frozen_at" TIMESTAMP(3),
  ADD COLUMN "frozen_reason" TEXT,
  ADD COLUMN "frozen_by_id" TEXT,
  ADD COLUMN "frozen_deposit_id" TEXT;
