-- depends-on: 20270127090001_commerce__order_customer_acted_at
-- The customers of one organisation, by its orders. CONCURRENTLY, and alone in
-- its file: orders are written while it builds.
CREATE INDEX CONCURRENTLY "orders_organization_id_user_id_idx" ON "orders"("organization_id", "user_id");
