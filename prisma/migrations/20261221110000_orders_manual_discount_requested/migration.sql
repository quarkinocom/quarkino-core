-- F-121: what an operator asked to take off, beside what came off.
--
-- Nullable and without a default: no rewrite of the table. A draft opened before
-- the column keeps the amount it has.
ALTER TABLE "orders" ADD COLUMN "manual_discount_requested_cents" INTEGER;
