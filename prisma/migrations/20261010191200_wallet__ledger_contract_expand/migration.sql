-- depends-on: 00000000000000_baseline
-- The wallet's ledger, widened for a contract any module can call (M80 T80.3).
-- Expand only: every column is new and nullable, so the release before this one
-- still reads and writes the tables it knows. The enum column "kind" stops
-- being required, because an entry of a kind a module registered has no value
-- in it; it is dropped a release later.

ALTER TABLE "wallet_ledger_entries"
    ADD COLUMN "kind_key" TEXT,
    ADD COLUMN "reference_type" TEXT,
    ADD COLUMN "reference_id" TEXT,
    ADD COLUMN "balance_after_minor" INTEGER;

ALTER TABLE "wallet_ledger_entries" ALTER COLUMN "kind" DROP NOT NULL;

ALTER TABLE "wallet_holds"
    ADD COLUMN "reference_type" TEXT,
    ADD COLUMN "reference_id" TEXT,
    ADD COLUMN "kind_key" TEXT;

-- What every entry already is, under the name the registry reads.
UPDATE "wallet_ledger_entries" SET "kind_key" = "kind"::text WHERE "kind_key" IS NULL;

-- The record an entry already names, readable as a reference too. An order
-- first: an entry that pays one may also carry a transfer or a deposit id.
UPDATE "wallet_ledger_entries"
   SET "reference_type" = CASE
           WHEN "order_id" IS NOT NULL THEN 'order'
           WHEN "deposit_id" IS NOT NULL THEN 'wallet_deposit'
           ELSE 'wallet_transfer'
       END,
       "reference_id" = COALESCE("order_id", "deposit_id", "transfer_id")
 WHERE "reference_type" IS NULL
   AND COALESCE("order_id", "deposit_id", "transfer_id") IS NOT NULL;

UPDATE "wallet_holds"
   SET "reference_type" = 'order', "reference_id" = "order_id"
 WHERE "reference_type" IS NULL AND "order_id" IS NOT NULL;

-- The balance after each entry: the running sum of its wallet's ledger in the
-- order the entries were written, the id breaking a tie inside one instant.
UPDATE "wallet_ledger_entries" AS entry
   SET "balance_after_minor" = running."balance"
  FROM (
        SELECT "id",
               SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount_minor" ELSE -"amount_minor" END)
                   OVER (PARTITION BY "wallet_id" ORDER BY "created_at", "id") AS "balance"
          FROM "wallet_ledger_entries"
       ) AS running
 WHERE running."id" = entry."id"
   AND entry."balance_after_minor" IS NULL;

ANALYZE "wallet_ledger_entries";

ANALYZE "wallet_holds";
