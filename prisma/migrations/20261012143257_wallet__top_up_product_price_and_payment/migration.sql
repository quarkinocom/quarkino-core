-- depends-on: 20261011193914_wallet__deposit_refund_checked_at
-- A top-up product with a price in a currency of its own, sold at a store, by
-- a payment method, or both (M81 T81.9, D81.7). Expand only: every statement
-- adds a column or relaxes one, and nothing an earlier release reads changes.

-- What a product's deposit is paid at, recorded when it is opened. Nullable,
-- with no default: no row is rewritten.
ALTER TABLE "wallet_deposits" ADD COLUMN     "price_currency_code" TEXT,
ADD COLUMN     "price_minor" INTEGER;

-- The two required columns arrive with a constant default, which Postgres
-- stores in the catalogue without rewriting the table, are filled from the
-- columns that held their meaning until now, and then lose the default: a
-- product created from here on has to say both.
ALTER TABLE "wallet_top_up_products" ADD COLUMN     "description" TEXT,
ADD COLUMN     "price_currency_code" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "sold_by_payment" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "title" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "visibility" TEXT NOT NULL DEFAULT 'listed',
ALTER COLUMN "provider_key" DROP NOT NULL,
ALTER COLUMN "provider_product_id" DROP NOT NULL;

-- A product was priced in the currency it credits, and had no name but its key.
UPDATE "wallet_top_up_products"
   SET "price_currency_code" = "currency_code",
       "title" = "key"
 WHERE "price_currency_code" = '' OR "title" = '';

ALTER TABLE "wallet_top_up_products" ALTER COLUMN "price_currency_code" DROP DEFAULT,
ALTER COLUMN "title" DROP DEFAULT;

-- Every row was written by the backfill.
ANALYZE "wallet_top_up_products";
