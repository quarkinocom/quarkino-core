-- depends-on: 20270112100900_helpdesk__desk_writes
-- #182 C12 (D-011 §4.8): the data lifecycle. One column and two partial indexes
-- on the conversations; nothing existing is read or rewritten.
--
-- `backstop_noticed_at`: when the organisation's operators were told that this
-- open guest conversation will be purged. The backstop purges only a
-- conversation noticed at least 30 days before, and after its last message, so
-- a missed nightly run can delay a purge and never skip the notice. A nullable
-- column with no default is a catalogue change, so nothing is rewritten.
-- AlterTable
ALTER TABLE "helpdesk_conversations" ADD COLUMN "backstop_noticed_at" TIMESTAMP(3);

-- The backstop's candidates: open, a guest's (no account), never answered in
-- public, aged from their last message (or their opening, with none).
-- lock-ok: the helpdesk serves nothing before this release, so helpdesk_conversations is empty and the build is instant.
CREATE INDEX "helpdesk_conversations_guest_backstop_idx" ON "helpdesk_conversations"((COALESCE("last_message_at", "created_at")))
  WHERE "is_open" AND "requester_user_id" IS NULL AND "last_agent_message_at" IS NULL;

-- A guest's conversations by the address they gave, which an account's proved
-- address reaches in its export and its erasure. Case-blind, as a mailbox is.
-- lock-ok: the same empty table.
CREATE INDEX "helpdesk_conversations_guest_address_idx" ON "helpdesk_conversations"((lower("requester_email")))
  WHERE "requester_user_id" IS NULL;
