-- depends-on: 00000000000000_baseline
-- #341: a stock location that is no longer used. Null while it is, as every one is today.
-- A nullable column with no default: no table rewrite.
ALTER TABLE "stock_locations" ADD COLUMN "retired_at" TIMESTAMP(3);
