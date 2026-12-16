-- depends-on: 20261012062831_push_devices_by_transport
-- The images of one value of a product's option (#1347): a row per value given any, the
-- images themselves attachments of it. A new, empty table: nothing to backfill, nothing locked.
-- CreateTable
CREATE TABLE "commerce_product_option_media" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "translation_group_id" TEXT NOT NULL,
    "option_key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "commerce_product_option_media_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commerce_product_option_media_organization_id_translation_g_key" ON "commerce_product_option_media"("organization_id", "translation_group_id", "option_key", "value");

-- AddForeignKey
ALTER TABLE "commerce_product_option_media" ADD CONSTRAINT "commerce_product_option_media_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
