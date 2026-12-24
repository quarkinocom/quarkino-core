-- #20 D14, ADR D-012 C: an operator's replacement for one catalogue message.

-- CreateTable
CREATE TABLE "message_overrides" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT,
    "locale" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "base_digest" TEXT NOT NULL,
    "created_by_id" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_overrides_pkey" PRIMARY KEY ("id"),
    -- Instance scope only, until organisation scope is built (D-012 C): that
    -- change drops this constraint and rewrites no row.
    CONSTRAINT "message_overrides_instance_only" CHECK ("organization_id" IS NULL)
);

-- One override per scope, locale and key. NULLS NOT DISTINCT so the instance's
-- row (a null organisation) is unique too; Prisma's schema cannot say this.
CREATE UNIQUE INDEX "message_overrides_scope_locale_key_key" ON "message_overrides"("organization_id", "locale", "key") NULLS NOT DISTINCT;

-- CreateIndex
CREATE INDEX "message_overrides_organization_id_updated_at_idx" ON "message_overrides"("organization_id", "updated_at");
