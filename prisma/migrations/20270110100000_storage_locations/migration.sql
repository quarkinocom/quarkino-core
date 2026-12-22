-- AlterTable
ALTER TABLE "data_export_requests" ADD COLUMN     "storage_target" TEXT;

-- AlterTable
ALTER TABLE "legal_document_renders" ADD COLUMN     "storage_target" TEXT;

-- AlterTable
ALTER TABLE "transfer_jobs" ADD COLUMN     "storage_target" TEXT;

-- AlterTable
ALTER TABLE "upload_grants" ADD COLUMN     "storage_target" TEXT;

-- CreateTable
CREATE TABLE "storage_config" (
    "id" TEXT NOT NULL DEFAULT 'instance',
    "active_location" TEXT NOT NULL,
    "private_location" TEXT,
    "fallback_location" TEXT,
    "mirror_location" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "storage_config_pkey" PRIMARY KEY ("id")
);
