-- #336: every public list asks whether an entry's early-access window has opened,
-- in the query, so that its total and its pages agree. Asked of the document, that
-- is a jsonb value extracted from every candidate row, the cost #1140 took out of
-- the entitlement. The window is a column Postgres derives, as `requires_entitlement`
-- is: null for an entry with none, which is nearly all of them.
--
-- The text as written, not a date: a cast from text to a date is not immutable, and
-- the value is free text, so the query reads it (`windowOpenedSql`).
-- lock-ok: a stored generated column rewrites the table. Lists and saves wait for the rewrite; see the upgrade note.
ALTER TABLE "entries" ADD COLUMN "early_access_until" text GENERATED ALWAYS AS (
  CASE WHEN jsonb_typeof(data -> 'early_access_until') = 'string'
    THEN NULLIF(btrim(data ->> 'early_access_until'), '') END
) STORED;

-- The catalogue's total was counted off an index alone. It now also asks for the
-- window and the role restriction, so the listing's index carries both.
DROP INDEX "entries_published_listing_idx";
-- lock-ok: built in the same transaction as the rewrite above, on a table nobody can read meanwhile.
CREATE INDEX "entries_published_listing_idx" ON "entries" USING btree ("content_type_id", "published_at" DESC NULLS LAST, "id" DESC)
  INCLUDE ("early_access_until", "visible_to_role_ids", "is_template")
  WHERE (("status" = 'PUBLISHED'::entry_status) AND ("deleted_at" IS NULL) AND ("requires_entitlement" IS NULL));

-- The few entries with a window, for the sweep that rebuilds the sitemap when one opens.
-- lock-ok: as above.
CREATE INDEX "entries_early_access_idx" ON "entries" ("id") WHERE ("early_access_until" IS NOT NULL);

-- A rewrite discards the table's statistics (docs/performance-budget.md).
ANALYZE "entries";
