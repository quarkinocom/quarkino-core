-- The streamed lookup's columns (docs/building-a-project.md, step 10b).
--
-- A second migration, as a project writes one when a table it already shipped
-- gains columns: nullable or defaulted, so no existing row is rewritten and the
-- table is locked for no longer than the catalogue change (docs/migrations.md).

ALTER TABLE "metered_lookup_lookups" ADD COLUMN IF NOT EXISTS "streamed" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "metered_lookup_lookups" ADD COLUMN IF NOT EXISTS "attempt" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "metered_lookup_lookups" ADD COLUMN IF NOT EXISTS "hold_id" TEXT;
ALTER TABLE "metered_lookup_lookups" ADD COLUMN IF NOT EXISTS "cost_minor" INTEGER;
-- The token of the lock that keeps a person to one streamed answer at a time
-- (step 10b): the request takes the lock, and the job gives it up by this.
ALTER TABLE "metered_lookup_lookups" ADD COLUMN IF NOT EXISTS "lock_token" TEXT;
