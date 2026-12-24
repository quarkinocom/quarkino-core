-- The saved view an export took its filters from, for the link back to it.
-- Nullable with no default: no table rewrite. No foreign key, on purpose: the
-- job keeps saying it came from a view after the view is deleted.
ALTER TABLE "transfer_jobs" ADD COLUMN "saved_view_id" TEXT;
