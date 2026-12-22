-- F-376: one live review per account and entry, held by the database.
-- Repair first: where an account has several live reviews on one entry, the earliest keeps its place and
-- the later ones are withdrawn (soft-deleted, as the author's own withdrawal does).
UPDATE "ugc_posts" p
SET "deleted_at" = NOW()
WHERE p."kind" = 'REVIEW'
  AND p."user_id" IS NOT NULL
  AND p."deleted_at" IS NULL
  AND EXISTS (
    SELECT 1 FROM "ugc_posts" e
    WHERE e."kind" = 'REVIEW'
      AND e."user_id" = p."user_id"
      AND e."entry_id" = p."entry_id"
      AND e."deleted_at" IS NULL
      AND (e."created_at", e."id") < (p."created_at", p."id")
  );

-- lock-ok: a short build over the reviews of one table; a guest's review (no user) is outside the rule.
CREATE UNIQUE INDEX "ugc_posts_one_review_per_user" ON "ugc_posts" ("entry_id", "user_id")
  WHERE "kind" = 'REVIEW' AND "user_id" IS NOT NULL AND "deleted_at" IS NULL;
