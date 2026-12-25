-- depends-on: 20270128100000_text_search_normalise
-- The search box's suggestions, read off a trigram index on the published
-- entries' folded TITLE alone (`text_search_normalise`). The catalogue's own
-- search folds the title, reference and tagline for each candidate it reads;
-- a suggestion folds one short title. Built without blocking a write, alone in
-- its migration.
CREATE INDEX CONCURRENTLY "entries_title_search_trgm_idx" ON "entries"
  USING GIN (text_search_normalise("title") gin_trgm_ops)
  WHERE "status" = 'PUBLISHED' AND "deleted_at" IS NULL;
