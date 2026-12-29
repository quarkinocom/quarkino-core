-- depends-on: 20270221090100_entries_search_text_stored_index
-- #356: a checkout reads the orders its basket already made, once before it prices
-- and once more under the basket's lock. Built without blocking a write, alone in
-- its migration.
CREATE INDEX CONCURRENTLY "orders_cart_id_idx" ON "orders"("cart_id");
