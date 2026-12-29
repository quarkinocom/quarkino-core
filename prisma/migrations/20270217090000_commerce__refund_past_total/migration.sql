-- depends-on: 00000000000000_baseline
-- #79: the part of a refund that gave back money taken past the order's total, once an
-- edit brought the total down. It was never a sale, so the revenue figures leave it out.
-- A constant default: no table rewrite, and a release without the column still inserts.
ALTER TABLE "order_refund_attempts" ADD COLUMN "past_total_minor" INTEGER NOT NULL DEFAULT 0;
