-- depends-on: 20270204100100_helpdesk__lifecycle
-- #182 C11 (`ticketing-technical.md` §2.10): the helpdesk's canned replies. One
-- new table; nothing existing is read or rewritten.
--
-- A reply with an owner is that operator's (personal); one with none is
-- shared, with the organisation or with one of its teams. A shortcut is
-- unique per operator per organisation, and among the shared replies of an
-- organisation: the second by the partial index below, since NULL owners are
-- distinct to the composite one.

-- CreateTable
CREATE TABLE "helpdesk_canned_replies" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "owner_user_id" TEXT,
    "department_id" TEXT,
    "shortcut" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" JSONB NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "helpdesk_canned_replies_pkey" PRIMARY KEY ("id"),
    -- What the write already refuses, held where no other writer can miss it.
    CONSTRAINT "helpdesk_canned_replies_shortcut_check" CHECK ("shortcut" ~ '^[a-z0-9_-]{1,32}$'),
    -- A personal reply is its owner's everywhere they work; a team is a shared reply's reach.
    CONSTRAINT "helpdesk_canned_replies_owner_or_team_check" CHECK ("owner_user_id" IS NULL OR "department_id" IS NULL)
);

-- CreateIndex
CREATE INDEX "helpdesk_canned_replies_organization_id_department_id_idx" ON "helpdesk_canned_replies"("organization_id", "department_id");

-- CreateIndex
CREATE UNIQUE INDEX "helpdesk_canned_replies_organization_id_owner_user_id_short_key" ON "helpdesk_canned_replies"("organization_id", "owner_user_id", "shortcut");

-- The shared replies' shortcuts, one per organisation.
CREATE UNIQUE INDEX "helpdesk_canned_replies_shared_shortcut_key" ON "helpdesk_canned_replies"("organization_id", "shortcut") WHERE "owner_user_id" IS NULL;

-- AddForeignKey
ALTER TABLE "helpdesk_canned_replies" ADD CONSTRAINT "helpdesk_canned_replies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_canned_replies" ADD CONSTRAINT "helpdesk_canned_replies_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_canned_replies" ADD CONSTRAINT "helpdesk_canned_replies_organization_id_department_id_fkey" FOREIGN KEY ("organization_id", "department_id") REFERENCES "departments"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "helpdesk_canned_replies" ADD CONSTRAINT "helpdesk_canned_replies_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
