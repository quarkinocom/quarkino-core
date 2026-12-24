-- depends-on: 20270201090000_product_units_max_per_order
-- Gift packaging options: a small catalogue per organisation, priced per
-- currency, and the one a basket chose. Three new tables; nothing existing is
-- read or rewritten.

-- CreateTable
CREATE TABLE "commerce_gift_packaging_options" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT,
    "image_asset_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_gift_packaging_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_gift_packaging_prices" (
    "id" TEXT NOT NULL,
    "option_id" TEXT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_gift_packaging_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_cart_gift_packagings" (
    "id" TEXT NOT NULL,
    "cart_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'cart',
    "option_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commerce_cart_gift_packagings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "commerce_gift_packaging_options_organization_id_is_active_p_idx" ON "commerce_gift_packaging_options"("organization_id", "is_active", "position");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_gift_packaging_options_organization_id_key_key" ON "commerce_gift_packaging_options"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_gift_packaging_prices_option_id_currency_code_key" ON "commerce_gift_packaging_prices"("option_id", "currency_code");

-- CreateIndex
CREATE INDEX "commerce_cart_gift_packagings_option_id_idx" ON "commerce_cart_gift_packagings"("option_id");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_cart_gift_packagings_cart_id_scope_key" ON "commerce_cart_gift_packagings"("cart_id", "scope");

-- AddForeignKey
ALTER TABLE "commerce_gift_packaging_options" ADD CONSTRAINT "commerce_gift_packaging_options_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_gift_packaging_prices" ADD CONSTRAINT "commerce_gift_packaging_prices_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "commerce_gift_packaging_options"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_cart_gift_packagings" ADD CONSTRAINT "commerce_cart_gift_packagings_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commerce_cart_gift_packagings" ADD CONSTRAINT "commerce_cart_gift_packagings_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "commerce_gift_packaging_options"("id") ON DELETE CASCADE ON UPDATE CASCADE;
