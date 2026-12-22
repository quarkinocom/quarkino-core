-- F-522: an order records the version of the terms document it was placed under.
-- A nullable column and a restricting foreign key added NOT VALID, so the table
-- is not scanned under the lock; the index and the validation follow, each in
-- its own migration.
ALTER TABLE "orders" ADD COLUMN "terms_version_id" TEXT;

ALTER TABLE "orders" ADD CONSTRAINT "orders_terms_version_id_fkey" FOREIGN KEY ("terms_version_id") REFERENCES "terms_document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
