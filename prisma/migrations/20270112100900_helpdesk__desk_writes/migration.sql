-- depends-on: 20270112100700_helpdesk__chat
-- #182 C5b (D-011 §9.1): the operator's writes. One column on the conversations,
-- the token an `If-Match` names on a desk write: raised by the fields an operator
-- edits, never by a message. A NOT NULL column with a constant default is a
-- catalogue change in PostgreSQL 11 and later, so nothing is rewritten.
-- AlterTable
ALTER TABLE "helpdesk_conversations" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
