-- A storefront that sends its key is served its organisation's own sitemap. A table of its own: the
-- release before this one upserts `sitemap_shards` by (format, locale, shard_index), and lists every row.
CREATE TABLE "organization_sitemap_shards" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT '*',
    "shard_index" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "url_count" INTEGER NOT NULL DEFAULT 0,
    "built_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_sitemap_shards_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organization_sitemap_shards_organization_id_format_locale_s_key" ON "organization_sitemap_shards"("organization_id", "format", "locale", "shard_index");

ALTER TABLE "organization_sitemap_shards" ADD CONSTRAINT "organization_sitemap_shards_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
