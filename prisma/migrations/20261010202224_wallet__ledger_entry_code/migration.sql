-- depends-on: 20261010195231_wallet__hold_expiry_index
-- The number a person quotes for a ledger entry (M80 T80.3). Expand only: a
-- nullable column the release before this one does not name, filled for the
-- rows it writes by the column's own default.

CREATE SEQUENCE "wallet_ledger_entries_code_seq" AS INTEGER;

-- Without the default first: with it, adding the column would number every
-- existing row in whatever order the table is stored in.
ALTER TABLE "wallet_ledger_entries" ADD COLUMN "code" INTEGER;

-- The entries that are already there, numbered in the order they were written.
UPDATE "wallet_ledger_entries" AS entry
   SET "code" = numbered."code"
  FROM (
        SELECT "id", ROW_NUMBER() OVER (ORDER BY "created_at", "id")::integer AS "code"
          FROM "wallet_ledger_entries"
       ) AS numbered
 WHERE numbered."id" = entry."id"
   AND entry."code" IS NULL;

-- The next entry takes the number after the last of them.
SELECT setval(
    '"wallet_ledger_entries_code_seq"',
    COALESCE((SELECT MAX("code") FROM "wallet_ledger_entries"), 0) + 1,
    false
);

ALTER TABLE "wallet_ledger_entries"
    ALTER COLUMN "code" SET DEFAULT nextval('wallet_ledger_entries_code_seq'::regclass);

ALTER SEQUENCE "wallet_ledger_entries_code_seq" OWNED BY "wallet_ledger_entries"."code";

ANALYZE "wallet_ledger_entries";
