-- CreateEnum
CREATE TYPE "division_pack_status" AS ENUM ('INSTALLING', 'INSTALLED', 'FAILED', 'UNINSTALLING');

-- CreateTable
CREATE TABLE "division_pack_installs" (
    "key" TEXT NOT NULL,
    "version" TEXT,
    "status" "division_pack_status" NOT NULL,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "requested_by_id" TEXT,
    "installed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "division_pack_installs_pkey" PRIMARY KEY ("key")
);
