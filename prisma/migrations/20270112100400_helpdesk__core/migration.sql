-- depends-on: 20270112100300_departments_composite_target
-- #182 C1 (D-011): the helpdesk's conversation core. Four new tables, their
-- enums and keys; nothing existing is read or rewritten.

-- CreateEnum
CREATE TYPE "helpdesk_author_type" AS ENUM ('REQUESTER', 'AGENT', 'SYSTEM', 'INTEGRATION');
-- CreateEnum
CREATE TYPE "helpdesk_visibility" AS ENUM ('PUBLIC', 'INTERNAL');
-- CreateEnum
CREATE TYPE "helpdesk_message_kind" AS ENUM ('TEXT', 'EVENT');
-- CreateTable
CREATE TABLE "helpdesk_conversations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "external_thread_id" TEXT,
    "requester_user_id" TEXT,
    "requester_visitor_id" TEXT,
    "requester_name" TEXT,
    "requester_email" TEXT,
    "requester_phone" TEXT,
    "requester_locale" TEXT,
    "department_id" TEXT,
    "assignee_id" TEXT,
    "is_open" BOOLEAN NOT NULL DEFAULT true,
    "closed_at" TIMESTAMP(3),
    "is_spam" BOOLEAN NOT NULL DEFAULT false,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "last_public_seq" INTEGER NOT NULL DEFAULT 0,
    "last_message_at" TIMESTAMP(3),
    "last_requester_message_at" TIMESTAMP(3),
    "last_agent_message_at" TIMESTAMP(3),
    "last_preview" TEXT,
    "last_emailed_public_seq" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "helpdesk_conversations_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "helpdesk_messages" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "public_seq" INTEGER,
    "kind" "helpdesk_message_kind" NOT NULL DEFAULT 'TEXT',
    "visibility" "helpdesk_visibility" NOT NULL DEFAULT 'PUBLIC',
    "author_type" "helpdesk_author_type" NOT NULL,
    "author_user_id" TEXT,
    "author_visitor_id" TEXT,
    "body" TEXT,
    "body_language" TEXT,
    "event" JSONB,
    "channel" TEXT NOT NULL,
    "client_message_id" TEXT,
    "external_id" TEXT,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "edited_at" TIMESTAMP(3),
    "redacted_at" TIMESTAMP(3),
    "redacted_by_id" TEXT,
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "helpdesk_messages_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "helpdesk_read_states" (
    "conversation_id" TEXT NOT NULL,
    "reader_key" TEXT NOT NULL,
    "user_id" TEXT,
    "delivered_seq" INTEGER NOT NULL DEFAULT 0,
    "read_seq" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "helpdesk_read_states_pkey" PRIMARY KEY ("conversation_id","reader_key")
);
-- CreateTable
CREATE TABLE "helpdesk_participants" (
    "conversation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "helpdesk_participants_pkey" PRIMARY KEY ("conversation_id","user_id")
);
-- CreateIndex
CREATE INDEX "helpdesk_conversations_organization_id_is_open_department_i_idx" ON "helpdesk_conversations"("organization_id", "is_open", "department_id", "last_message_at");
-- CreateIndex
CREATE INDEX "helpdesk_conversations_organization_id_assignee_id_is_open__idx" ON "helpdesk_conversations"("organization_id", "assignee_id", "is_open", "last_message_at");
-- CreateIndex
CREATE INDEX "helpdesk_conversations_requester_user_id_last_message_at_idx" ON "helpdesk_conversations"("requester_user_id", "last_message_at");
-- CreateIndex
CREATE INDEX "helpdesk_conversations_requester_visitor_id_last_message_at_idx" ON "helpdesk_conversations"("requester_visitor_id", "last_message_at");
-- CreateIndex
CREATE INDEX "helpdesk_conversations_is_open_closed_at_idx" ON "helpdesk_conversations"("is_open", "closed_at");
-- CreateIndex
CREATE INDEX "helpdesk_conversations_tags_idx" ON "helpdesk_conversations" USING GIN ("tags");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_conversations_organization_id_channel_external_thr_key" ON "helpdesk_conversations"("organization_id", "channel", "external_thread_id");
-- CreateIndex
CREATE INDEX "helpdesk_messages_author_user_id_idx" ON "helpdesk_messages"("author_user_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_messages_conversation_id_seq_key" ON "helpdesk_messages"("conversation_id", "seq");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_messages_conversation_id_public_seq_key" ON "helpdesk_messages"("conversation_id", "public_seq");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_messages_conversation_id_client_message_id_key" ON "helpdesk_messages"("conversation_id", "client_message_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_messages_conversation_id_external_id_key" ON "helpdesk_messages"("conversation_id", "external_id");
-- CreateIndex
CREATE INDEX "helpdesk_read_states_user_id_idx" ON "helpdesk_read_states"("user_id");
-- CreateIndex
CREATE INDEX "helpdesk_participants_user_id_idx" ON "helpdesk_participants"("user_id");
-- AddForeignKey
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_requester_user_id_fkey" FOREIGN KEY ("requester_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "helpdesk_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_redacted_by_id_fkey" FOREIGN KEY ("redacted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_read_states" ADD CONSTRAINT "helpdesk_read_states_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "helpdesk_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_read_states" ADD CONSTRAINT "helpdesk_read_states_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_participants" ADD CONSTRAINT "helpdesk_participants_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "helpdesk_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_participants" ADD CONSTRAINT "helpdesk_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A conversation is with somebody: an account, a widget visitor, or a guest's address.
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_requester_present"
  CHECK ("requester_user_id" IS NOT NULL OR "requester_visitor_id" IS NOT NULL OR "requester_email" IS NOT NULL);

-- The unassigned queue: open conversations nobody owns, by team and age.
CREATE INDEX "helpdesk_conversations_unassigned_idx" ON "helpdesk_conversations"("organization_id", "department_id", "last_message_at")
  WHERE "assignee_id" IS NULL AND "is_open";

-- A public message has a public place, and a note never does.
ALTER TABLE "helpdesk_messages" ADD CONSTRAINT "helpdesk_messages_public_seq_iff_public"
  CHECK (("visibility" = 'PUBLIC') = ("public_seq" IS NOT NULL));

-- The republish sweep reads only what was never published.
CREATE INDEX "helpdesk_messages_unpublished_idx" ON "helpdesk_messages"("created_at")
  WHERE "published_at" IS NULL;
