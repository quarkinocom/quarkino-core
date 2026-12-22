-- CreateEnum
CREATE TYPE "StorageMigrationStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "StorageMigrationItemStatus" AS ENUM ('COPIED', 'PRESENT', 'ABSENT', 'FAILED', 'SOURCE_DELETED');

-- CreateTable
CREATE TABLE "storage_migrations" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "activate" BOOLEAN NOT NULL DEFAULT false,
    "status" "StorageMigrationStatus" NOT NULL DEFAULT 'QUEUED',
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "rows_total" INTEGER NOT NULL DEFAULT 0,
    "rows_moved" INTEGER NOT NULL DEFAULT 0,
    "rows_skipped" INTEGER NOT NULL DEFAULT 0,
    "rows_failed" INTEGER NOT NULL DEFAULT 0,
    "objects_copied" INTEGER NOT NULL DEFAULT 0,
    "bytes_copied" BIGINT NOT NULL DEFAULT 0,
    "tables" JSONB NOT NULL DEFAULT '{}',
    "last_error" TEXT,
    "started_by_id" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "source_delete_requested_at" TIMESTAMP(3),
    "source_deleted_by_id" TEXT,
    "source_deleted_at" TIMESTAMP(3),
    "source_objects_deleted" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "storage_migrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storage_migration_items" (
    "id" TEXT NOT NULL,
    "migration_id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "row_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" "StorageMigrationItemStatus" NOT NULL,
    "bytes" BIGINT,
    "sha256" TEXT,
    "wrote_target" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "storage_migration_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "storage_migrations_created_at_idx" ON "storage_migrations"("created_at");

-- CreateIndex
CREATE INDEX "storage_migration_items_migration_id_status_idx" ON "storage_migration_items"("migration_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "storage_migration_items_migration_id_table_name_row_id_key_key" ON "storage_migration_items"("migration_id", "table_name", "row_id", "key");

-- AddForeignKey
ALTER TABLE "storage_migration_items" ADD CONSTRAINT "storage_migration_items_migration_id_fkey" FOREIGN KEY ("migration_id") REFERENCES "storage_migrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One migration at a time (#158 C): a second asked for while one is queued or
-- running is refused by the database, not by a read that two requests could
-- both pass. The table is new and empty, so the build takes no time.
CREATE UNIQUE INDEX "storage_migrations_one_in_flight" ON "storage_migrations" ((true)) WHERE "status" IN ('QUEUED', 'RUNNING');
