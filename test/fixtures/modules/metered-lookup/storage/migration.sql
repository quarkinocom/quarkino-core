-- The reference module's table (see `schema.prisma` beside this file).
--
-- A new table, so everything is created in one migration: there is no existing
-- row to lock. A change to a table that exists is another matter
-- (docs/migrations.md): an index is built CONCURRENTLY, alone in its own
-- migration, and a foreign key is added NOT VALID and validated in a later one.

CREATE TABLE IF NOT EXISTS "metered_lookup_lookups" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "price_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "answer" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "metered_lookup_lookups_pkey" PRIMARY KEY ("id"),
    -- A module's table points at the kernel only through a published column,
    -- and says what happens to its rows when the account goes.
    CONSTRAINT "metered_lookup_lookups_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "metered_lookup_lookups_user_id_created_at_id_idx"
    ON "metered_lookup_lookups"("user_id", "created_at", "id");

CREATE INDEX IF NOT EXISTS "metered_lookup_lookups_created_at_id_idx"
    ON "metered_lookup_lookups"("created_at", "id");
