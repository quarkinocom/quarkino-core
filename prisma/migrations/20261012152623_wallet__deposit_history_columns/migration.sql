-- depends-on: 20261012143257_wallet__top_up_product_price_and_payment
-- What a purchase history shows of a deposit (M81 T81.10): the product it
-- bought, by the key and the title it had, and the payment method it is paid
-- through. Expand only: three nullable columns with no default, so no row is
-- rewritten by the statement that adds them.
ALTER TABLE "wallet_deposits" ADD COLUMN     "payment_method_key" TEXT,
ADD COLUMN     "product_key" TEXT,
ADD COLUMN     "product_title" TEXT;

-- A deposit opened before this release names its product as the product is
-- called now: the name it had then was not kept. Only the deposits that bought
-- a product are written. `payment_method_key` is not filled: what a deposit
-- was paid through is the payments module's to say, and it is read from there.
UPDATE "wallet_deposits" AS d
   SET "product_key" = p."key",
       "product_title" = p."title"
  FROM "wallet_top_up_products" AS p
 WHERE d."product_id" = p."id"
   AND d."product_key" IS NULL;

-- A share of the rows was written by the backfill.
ANALYZE "wallet_deposits";
