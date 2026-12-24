-- depends-on: 20270127100000_text_search_normalise
-- The catalogue's search, read off a trigram index on the published entries'
-- search text (`entries_search_text`). Built without blocking a write, alone in
-- its migration.
CREATE INDEX CONCURRENTLY "entries_search_text_trgm_idx" ON "entries"
  USING GIN (entries_search_text("title", "data") gin_trgm_ops)
  WHERE "status" = 'PUBLISHED' AND "deleted_at" IS NULL;
