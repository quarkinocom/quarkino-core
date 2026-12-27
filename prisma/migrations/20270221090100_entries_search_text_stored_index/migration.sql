-- depends-on: 20270221090000_entries_search_text_column
-- #297: the trigram index on the stored search text. It serves the grid's search and
-- the search box, whose titles are the text's first part. Built without blocking a
-- write, alone in its migration.
CREATE INDEX CONCURRENTLY "entries_search_text_stored_trgm_idx" ON "entries"
  USING GIN ("search_text" gin_trgm_ops)
  WHERE "status" = 'PUBLISHED' AND "deleted_at" IS NULL;
