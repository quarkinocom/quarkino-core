-- depends-on: 20270204100300_helpdesk__chat_routing
-- #183 D3 (livechat-technical §3.1): the widget's visitor rates the chat once it
-- ended. Three nullable columns on the chat sessions and one CHECK; nothing
-- existing is read or rewritten (a nullable column with no default is a
-- catalogue change).
-- AlterTable
ALTER TABLE "helpdesk_chat_sessions" ADD COLUMN "rating_up" BOOLEAN,
ADD COLUMN "rating_comment" TEXT,
ADD COLUMN "rated_at" TIMESTAMP(3);

-- A rating is a verdict and its time together, on an ended session only, and
-- a comment never stands without its verdict.
-- lock-ok: the helpdesk serves nothing before this release, so helpdesk_chat_sessions is empty and the validation is instant.
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_rating_whole"
  CHECK (
    ("rating_up" IS NULL) = ("rated_at" IS NULL)
    AND ("rating_comment" IS NULL OR "rating_up" IS NOT NULL)
    AND ("rating_up" IS NULL OR "state" = 'ENDED')
  );
