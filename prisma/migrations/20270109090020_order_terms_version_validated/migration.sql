-- F-522: the foreign key of 20270109090000_order_terms_version, validated.
-- `VALIDATE CONSTRAINT` reads the table without blocking a write to it.
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_terms_version_id_fkey";
