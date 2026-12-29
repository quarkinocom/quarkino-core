-- depends-on: 20270128100000_text_search_normalise
-- #297: the catalogue's search text as a column Postgres keeps, instead of an
-- expression worked out again for every match. A trigram index says which entries
-- MAY hold a text, and each one is then compared: with the text behind an
-- expression, that is the title, the reference and the tagline folded again, about
-- 30 µs an entry, for every entry that matches and again for the count.
--
-- `entries_search_text` stays the one definition of the text. It and the two indexes
-- on expressions, `entries_search_text_trgm_idx` and `entries_title_search_trgm_idx`,
-- are what 1.0.0-rc.4 searches by: they go a release later, so that going back to it
-- does not cost its search an index (docs/migrations.md, "Expand and contract").
-- lock-ok: a stored generated column rewrites the table. Reads and saves wait for the rewrite; see the upgrade note.
ALTER TABLE "entries" ADD COLUMN "search_text" text GENERATED ALWAYS AS (
  entries_search_text("title", "data")
) STORED;

-- A rewrite discards the table's statistics (docs/performance-budget.md).
ANALYZE "entries";
