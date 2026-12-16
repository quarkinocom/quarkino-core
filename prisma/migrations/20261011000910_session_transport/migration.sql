-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "device_id" TEXT,
ADD COLUMN     "transport" TEXT NOT NULL DEFAULT 'cookie';
