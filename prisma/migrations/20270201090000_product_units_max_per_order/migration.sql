-- The most one order may take of a unit. Null is no cap, as every unit is today.
-- A nullable column with no default: no table rewrite.
ALTER TABLE "product_units" ADD COLUMN "max_per_order" INTEGER;
