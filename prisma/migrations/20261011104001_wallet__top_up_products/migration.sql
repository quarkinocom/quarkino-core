-- depends-on: 20261011012945_terms_documents
-- Two states a deposit can end in (M80 T80.5). Added and not used in this migration.
ALTER TYPE "wallet_deposit_status" ADD VALUE 'SUPERSEDED';

ALTER TYPE "wallet_deposit_status" ADD VALUE 'REVERSED';

-- AlterTable
ALTER TABLE "wallet_deposits" ADD COLUMN     "payload" TEXT,
ADD COLUMN     "product_id" TEXT,
ADD COLUMN     "provider_purchase_id" TEXT,
ADD COLUMN     "receipt_hash" TEXT,
ADD COLUMN     "receipt_provider_key" TEXT,
ADD COLUMN     "refund_reported_at" TIMESTAMP(3),
ADD COLUMN     "reversal_entry_id" TEXT,
ADD COLUMN     "superseded_by_id" TEXT;

-- CreateTable
CREATE TABLE "wallet_top_up_products" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "credit_minor" INTEGER NOT NULL,
    "price_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_product_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "wallet_top_up_products_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_top_up_products_key_key" ON "wallet_top_up_products"("key");

-- CreateIndex
CREATE INDEX "wallet_top_up_products_enabled_price_minor_idx" ON "wallet_top_up_products"("enabled", "price_minor");

-- AddForeignKey. NOT VALID: no existing deposit names a product, and the scan that proves it
-- is the next migration's, which does not block a write.
ALTER TABLE "wallet_deposits" ADD CONSTRAINT "wallet_deposits_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "wallet_top_up_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
