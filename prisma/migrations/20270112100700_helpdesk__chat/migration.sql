-- depends-on: 20270112100400_helpdesk__core
-- #183 D1 (D-011 §4.4, §4.7): the helpdesk's live chat models. Four new tables
-- and their enums; on the conversations, one unique index (the composite-key
-- target a session points at) and the key to the visitor the column from C1
-- names. Nothing existing is rewritten: every helpdesk table is empty until
-- the module serves.
-- CreateEnum
CREATE TYPE "helpdesk_chat_state" AS ENUM ('QUEUED', 'OFFERED', 'ACTIVE', 'ENDED');
-- CreateEnum
CREATE TYPE "helpdesk_agent_status" AS ENUM ('ONLINE', 'AWAY', 'OFFLINE');
-- CreateTable
CREATE TABLE "helpdesk_chat_sessions" (
    "id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "department_id" TEXT,
    "state" "helpdesk_chat_state" NOT NULL DEFAULT 'QUEUED',
    "agent_id" TEXT,
    "first_seq" INTEGER NOT NULL,
    "last_seq" INTEGER,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offered_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "ended_by" TEXT,
    "missed" BOOLEAN NOT NULL DEFAULT false,
    "page_url" TEXT,
    "idle_warned_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "helpdesk_chat_sessions_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "helpdesk_widgets" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "department_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "config" JSONB NOT NULL DEFAULT '{}',
    "allowed_origins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "identity_mode" TEXT NOT NULL DEFAULT 'anonymous',
    "jwt_secret" TEXT,
    "jwt_secret_rotated_at" TIMESTAMP(3),
    "offline_mode" TEXT NOT NULL DEFAULT 'ticket',
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "helpdesk_widgets_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "helpdesk_visitors" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "widget_id" TEXT,
    "token_hash" TEXT NOT NULL,
    "external_id" TEXT,
    "user_id" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "locale" TEXT,
    "ip_hash" TEXT,
    "user_agent" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "no_conversation_since" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_visitors_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "helpdesk_agent_profiles" (
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" "helpdesk_agent_status" NOT NULL DEFAULT 'OFFLINE',
    "status_changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "max_concurrent_chats" INTEGER,
    "last_assigned_at" TIMESTAMP(3),
    "display_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "helpdesk_agent_profiles_pkey" PRIMARY KEY ("organization_id","user_id")
);
-- CreateIndex
CREATE INDEX "helpdesk_chat_sessions_organization_id_state_department_id__idx" ON "helpdesk_chat_sessions"("organization_id", "state", "department_id", "queued_at");
-- CreateIndex
CREATE INDEX "helpdesk_chat_sessions_state_updated_at_idx" ON "helpdesk_chat_sessions"("state", "updated_at");
-- CreateIndex
CREATE INDEX "helpdesk_chat_sessions_conversation_id_created_at_idx" ON "helpdesk_chat_sessions"("conversation_id", "created_at");
-- CreateIndex
CREATE INDEX "helpdesk_chat_sessions_agent_id_idx" ON "helpdesk_chat_sessions"("agent_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_widgets_key_key" ON "helpdesk_widgets"("key");
-- CreateIndex
CREATE INDEX "helpdesk_widgets_organization_id_idx" ON "helpdesk_widgets"("organization_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_widgets_organization_id_id_key" ON "helpdesk_widgets"("organization_id", "id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_visitors_token_hash_key" ON "helpdesk_visitors"("token_hash");
-- CreateIndex
CREATE INDEX "helpdesk_visitors_organization_id_user_id_idx" ON "helpdesk_visitors"("organization_id", "user_id");
-- CreateIndex
CREATE INDEX "helpdesk_visitors_user_id_idx" ON "helpdesk_visitors"("user_id");
-- CreateIndex
CREATE INDEX "helpdesk_visitors_no_conversation_since_idx" ON "helpdesk_visitors"("no_conversation_since");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_visitors_organization_id_external_id_key" ON "helpdesk_visitors"("organization_id", "external_id");
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_visitors_organization_id_id_key" ON "helpdesk_visitors"("organization_id", "id");
-- CreateIndex
CREATE INDEX "helpdesk_agent_profiles_organization_id_status_idx" ON "helpdesk_agent_profiles"("organization_id", "status");
-- CreateIndex
CREATE INDEX "helpdesk_agent_profiles_user_id_idx" ON "helpdesk_agent_profiles"("user_id");
-- CreateIndex
-- lock-ok: the helpdesk serves nothing before this release, so helpdesk_conversations is empty and the build is instant.
CREATE UNIQUE INDEX "helpdesk_conversations_organization_id_id_key" ON "helpdesk_conversations"("organization_id", "id");
-- AddForeignKey
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_organization_id_conversation_id_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "helpdesk_conversations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_widgets" ADD CONSTRAINT "helpdesk_widgets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_visitors" ADD CONSTRAINT "helpdesk_visitors_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_visitors" ADD CONSTRAINT "helpdesk_visitors_organization_id_widget_id_fkey" FOREIGN KEY ("organization_id", "widget_id") REFERENCES "helpdesk_widgets"("organization_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_visitors" ADD CONSTRAINT "helpdesk_visitors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_agent_profiles" ADD CONSTRAINT "helpdesk_agent_profiles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "helpdesk_agent_profiles" ADD CONSTRAINT "helpdesk_agent_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
-- lock-ok: the same empty table: no conversation names a visitor before this release.
ALTER TABLE "helpdesk_conversations" ADD CONSTRAINT "helpdesk_conversations_organization_id_requester_visitor_i_fkey" FOREIGN KEY ("organization_id", "requester_visitor_id") REFERENCES "helpdesk_visitors"("organization_id", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- A conversation has at most one session that has not ended: a message after
-- the end opens a new one (D-011 §4.4).
CREATE UNIQUE INDEX "helpdesk_chat_sessions_one_live_idx" ON "helpdesk_chat_sessions"("conversation_id")
  WHERE "state" <> 'ENDED';

-- How a session ended, in the machine's words (`chat-state.ts`), and only once it has.
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_ended_by_known"
  CHECK ("ended_by" IS NULL OR "ended_by" IN ('requester', 'agent', 'idle', 'system', 'converted'));
ALTER TABLE "helpdesk_chat_sessions" ADD CONSTRAINT "helpdesk_chat_sessions_ended_iff_stamped"
  CHECK (("state" = 'ENDED') = ("ended_at" IS NOT NULL));

-- A visitor's retention ages from when no conversation names it any more, and
-- never while one does. Kept here rather than by the services, because a
-- conversation also leaves by its own retention purge and by an organisation's
-- delete, neither of which runs a service.
--
-- Each branch locks the visitor's row before it looks, so two transactions
-- naming and un-naming one visitor take turns: the second reads what the first
-- committed. Without it, one deleting the last conversation while another adds
-- a new one would leave a named visitor with its clock running, and the purge
-- would fail on the key. The lock does not conflict with the key share a new
-- conversation's foreign key takes.
CREATE FUNCTION "helpdesk_visitor_no_conversation_since"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'DELETE' AND NEW."requester_visitor_id" IS NOT NULL THEN
    PERFORM 1 FROM "helpdesk_visitors" WHERE "id" = NEW."requester_visitor_id" FOR NO KEY UPDATE;
    UPDATE "helpdesk_visitors" SET "no_conversation_since" = NULL
     WHERE "id" = NEW."requester_visitor_id" AND "no_conversation_since" IS NOT NULL;
  END IF;
  IF TG_OP <> 'INSERT' AND OLD."requester_visitor_id" IS NOT NULL
     AND (TG_OP = 'DELETE' OR NEW."requester_visitor_id" IS DISTINCT FROM OLD."requester_visitor_id") THEN
    PERFORM 1 FROM "helpdesk_visitors" WHERE "id" = OLD."requester_visitor_id" FOR NO KEY UPDATE;
    UPDATE "helpdesk_visitors" v SET "no_conversation_since" = CURRENT_TIMESTAMP
     WHERE v."id" = OLD."requester_visitor_id" AND v."no_conversation_since" IS NULL
       AND NOT EXISTS (SELECT 1 FROM "helpdesk_conversations" c WHERE c."requester_visitor_id" = v."id");
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER "helpdesk_conversations_visitor_since"
  AFTER INSERT OR UPDATE OF "requester_visitor_id" OR DELETE ON "helpdesk_conversations"
  FOR EACH ROW EXECUTE FUNCTION "helpdesk_visitor_no_conversation_since"();
