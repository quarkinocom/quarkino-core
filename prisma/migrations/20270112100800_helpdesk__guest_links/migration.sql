-- depends-on: 20270112100700_helpdesk__chat
-- #182 C6 (`ticketing-technical.md` §2.12): a guest's link to the one
-- conversation they opened. One new table; nothing existing is read or rewritten.

-- CreateTable
CREATE TABLE "helpdesk_guest_links" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "helpdesk_guest_links_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_guest_links_token_hash_key" ON "helpdesk_guest_links"("token_hash");
-- CreateIndex
CREATE INDEX "helpdesk_guest_links_conversation_id_idx" ON "helpdesk_guest_links"("conversation_id");
-- CreateIndex
CREATE INDEX "helpdesk_guest_links_email_idx" ON "helpdesk_guest_links"("email");
-- CreateIndex
CREATE INDEX "helpdesk_guest_links_expires_at_idx" ON "helpdesk_guest_links"("expires_at");
-- AddForeignKey
ALTER TABLE "helpdesk_guest_links" ADD CONSTRAINT "helpdesk_guest_links_organization_id_conversation_id_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "helpdesk_conversations"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
