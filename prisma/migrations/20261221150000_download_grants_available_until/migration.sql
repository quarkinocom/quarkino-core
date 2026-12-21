-- F-134: until when a purchase may be downloaded, apart from the life of one
-- link. `expires_at` was both, so asking for a link replaced the window with the
-- link's short life and nothing ever ended. Null: no end recorded, which is
-- every grant from before this migration; those keep what their buyers have.
ALTER TABLE "download_grants" ADD COLUMN "available_until" TIMESTAMP(3);
