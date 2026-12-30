-- #356: what a storage migration activated, beside how it ended. Nullable with no
-- default, so no row is rewritten, and the release before never reads it. A
-- migration that ended before this has it in its audit row alone.
ALTER TABLE "storage_migrations" ADD COLUMN "activated" JSONB;
