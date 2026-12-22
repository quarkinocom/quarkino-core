-- depends-on: 20270108110000_entries_group_locale_repair
-- Alone in its migration, so it is built without blocking a write to the entries. The repair before it
-- left no group with two live entries of one language; were one to appear in between (a race that this
-- index exists to stop), the build fails and leaves an INVALID index, to be dropped and built again.
CREATE UNIQUE INDEX CONCURRENTLY "entries_translation_group_locale_live" ON "entries" ("translation_group_id", "locale") WHERE "deleted_at" IS NULL;
