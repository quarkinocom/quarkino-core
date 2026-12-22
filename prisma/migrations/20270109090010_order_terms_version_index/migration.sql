-- depends-on: 20270109090000_order_terms_version
-- Alone in its migration, so it is built without blocking a write to the orders.
CREATE INDEX CONCURRENTLY "orders_terms_version_id_idx" ON "orders"("terms_version_id");
