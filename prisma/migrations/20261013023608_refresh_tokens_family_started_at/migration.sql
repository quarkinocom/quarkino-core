-- When a session began, on every token of it (M81 T81.21). The longest a
-- session may last (`auth_session_max_days`) is measured from this moment, and
-- a rotation copies it to the token it issues. Expand only: nullable, with no
-- default, so no row is rewritten and an earlier release reads the table as
-- it did.
ALTER TABLE "refresh_tokens" ADD COLUMN     "family_started_at" TIMESTAMP(3);

-- A session that was never refreshed is one token, and began when that token
-- was made. Filled for the tokens that can still be presented: a revoked one
-- is never rotated again, and nothing would read its value.
--
-- A live token that HAS a predecessor is left null: its family began before
-- it, and the walk back to the first token has no index to use. It is held to
-- its own creation time when it is next presented, which is before this
-- migration ran, so the limit counts from a moment in the session's own past
-- and never from the upgrade.
UPDATE "refresh_tokens" AS t
   SET "family_started_at" = t."created_at"
 WHERE t."revoked_at" IS NULL
   AND t."replaced_by_token_id" IS NULL
   AND NOT EXISTS (
         SELECT 1 FROM "refresh_tokens" AS p WHERE p."replaced_by_token_id" = t."id"
       );

-- The backfill touched every live row.
ANALYZE "refresh_tokens";
