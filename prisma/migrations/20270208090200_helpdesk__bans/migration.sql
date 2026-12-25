-- depends-on: 20270208090100_helpdesk__widget_api
-- #183 D9: an organisation bans a widget visitor, and perhaps its address or
-- its address's bucket; a `jwt` widget's site user is one visitor per widget.
-- A new table, a nullable column with no default (a catalogue change), and a
-- unique index swapped for a narrower one. Nothing existing is rewritten.

-- The bucket an address belongs to (an IPv6 /64, an IPv4 address), as a keyed
-- digest, so a ban can cover it.
-- AlterTable
ALTER TABLE "helpdesk_visitors" ADD COLUMN "bucket_hash" TEXT;

-- A site user's id is the widget's own, not the organisation's: two `jwt`
-- widgets of one organisation, each with its own secret, never share a user.
-- The new index is created first, so no moment holds neither.
-- lock-ok: the helpdesk serves nothing before this release, so helpdesk_visitors is empty and the build is instant.
CREATE UNIQUE INDEX "helpdesk_visitors_organization_id_widget_id_external_id_key" ON "helpdesk_visitors"("organization_id", "widget_id", "external_id");

-- DropIndex
DROP INDEX "helpdesk_visitors_organization_id_external_id_key";

-- CreateTable
CREATE TABLE "helpdesk_bans" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "visitor_id" TEXT NOT NULL,
    "covers" TEXT NOT NULL DEFAULT 'visitor',
    "address_hash" TEXT,
    "bucket_hash" TEXT,
    "reason" TEXT,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "helpdesk_bans_pkey" PRIMARY KEY ("id"),
    -- What a ban covers names the one digest it holds, and no other.
    CONSTRAINT "helpdesk_bans_covers_whole" CHECK (
      ("covers" = 'visitor' AND "address_hash" IS NULL AND "bucket_hash" IS NULL)
      OR ("covers" = 'address' AND "address_hash" IS NOT NULL AND "bucket_hash" IS NULL)
      OR ("covers" = 'bucket' AND "address_hash" IS NULL AND "bucket_hash" IS NOT NULL)
    )
);

-- CreateIndex
CREATE INDEX "helpdesk_bans_organization_id_visitor_id_idx" ON "helpdesk_bans"("organization_id", "visitor_id");

-- CreateIndex
CREATE INDEX "helpdesk_bans_organization_id_address_hash_idx" ON "helpdesk_bans"("organization_id", "address_hash");

-- CreateIndex
CREATE INDEX "helpdesk_bans_organization_id_bucket_hash_idx" ON "helpdesk_bans"("organization_id", "bucket_hash");

-- CreateIndex
CREATE INDEX "helpdesk_bans_expires_at_idx" ON "helpdesk_bans"("expires_at");

-- AddForeignKey
ALTER TABLE "helpdesk_bans" ADD CONSTRAINT "helpdesk_bans_organization_id_visitor_id_fkey" FOREIGN KEY ("organization_id", "visitor_id") REFERENCES "helpdesk_visitors"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;
