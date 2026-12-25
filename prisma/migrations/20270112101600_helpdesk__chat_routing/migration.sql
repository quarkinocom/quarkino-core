-- depends-on: 20270112101300_helpdesk__lifecycle
-- #183 D5 (`livechat-technical.md` §4.2, §4.4, §6): what a team's live chat
-- needs beside its routing strategy. Three nullable columns on a small table:
-- no rewrite, so no ANALYZE. Null keeps today's behaviour (always open, no
-- queue limit, three chats per operator).

-- AlterTable
ALTER TABLE "helpdesk_department_settings" ADD COLUMN     "max_concurrent_chats" INTEGER,
ADD COLUMN     "max_queue_length" INTEGER,
ADD COLUMN     "office_hours" JSONB;

-- 0 lets no chat wait (a team with nobody free is offline); an operator takes at least one.
-- lock-ok: one row per department, and the columns were added just above, all null: the scan is instant.
ALTER TABLE "helpdesk_department_settings" ADD CONSTRAINT "helpdesk_department_settings_max_queue_length_check" CHECK ("max_queue_length" IS NULL OR "max_queue_length" BETWEEN 0 AND 10000);
-- lock-ok: the same small table and the same new, null column.
ALTER TABLE "helpdesk_department_settings" ADD CONSTRAINT "helpdesk_department_settings_max_concurrent_chats_check" CHECK ("max_concurrent_chats" IS NULL OR "max_concurrent_chats" BETWEEN 1 AND 100);
