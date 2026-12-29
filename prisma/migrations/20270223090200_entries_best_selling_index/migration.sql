-- depends-on: 20270223090100_entries_product_rankings
-- #65: the `best_selling` sort is read off this index, as each of the others is off its own
-- (#11). Built without blocking a write, alone in its migration.
CREATE INDEX CONCURRENTLY "entries_published_best_selling_idx" ON "entries"
  USING btree ("content_type_id", "units_sold" DESC, "published_at" DESC NULLS LAST, "id" DESC)
  WHERE (("status" = 'PUBLISHED'::entry_status) AND ("deleted_at" IS NULL) AND ("requires_entitlement" IS NULL));
