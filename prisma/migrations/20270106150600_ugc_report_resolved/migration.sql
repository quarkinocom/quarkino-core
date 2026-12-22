-- F-437: a moderator's approval settles the reports against a post. They stay as history;
-- the post's report count and its re-hold threshold count only the open ones.
ALTER TABLE "ugc_reports" ADD COLUMN "resolved_at" TIMESTAMP(3);
