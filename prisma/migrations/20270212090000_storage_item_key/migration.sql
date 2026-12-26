-- #339: deleting an object asks which migrations left a copy of its key at
-- their source, so an erased file does not survive a storage move there.
-- lock-ok: one row per object a storage migration moved, written only by the migration's own worker, one job at a time.
CREATE INDEX "storage_migration_items_key_idx" ON "storage_migration_items"("key");
