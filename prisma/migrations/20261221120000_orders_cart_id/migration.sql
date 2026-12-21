-- F-130: which basket an order was placed from, so that paying empties it.
--
-- Nullable and without a default: no rewrite of the table. No foreign key: the
-- basket may be gone long before the order is. An order from before the column
-- empties nothing, as before.
ALTER TABLE "orders" ADD COLUMN "cart_id" TEXT;
