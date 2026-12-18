-- F-074: who made a post private. `is_private` was one flag shared by the author
-- and the moderator, so a moderator lifting their own "hide" could publish a post
-- its author had kept private.
ALTER TABLE "ugc_posts" ADD COLUMN "author_private" BOOLEAN NOT NULL DEFAULT false;

-- A private post no moderator ever touched was made private by its author. One a
-- moderator toggled is left to the moderator: the log cannot say which of the two
-- came first, and refusing a moderator their own undo is the lesser harm only when
-- the author's choice is known.
UPDATE "ugc_posts" p
SET "author_private" = true
WHERE p."is_private"
  AND NOT EXISTS (
    SELECT 1 FROM "audit_logs" a
    WHERE a."action" = 'ugc.privacy_changed' AND a."target_id" = p."id"
  );

ANALYZE "ugc_posts";
