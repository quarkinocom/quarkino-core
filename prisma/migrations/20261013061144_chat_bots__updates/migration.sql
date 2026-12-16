-- depends-on: 20261013055545_external_identities_unreachable_at
-- CreateEnum
CREATE TYPE "chat_bots_update_status" AS ENUM ('PENDING', 'HANDLED', 'FAILED', 'KEPT');

-- CreateTable
CREATE TABLE "chat_bots_updates" (
    "id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "update_id" BIGINT NOT NULL,
    "chat_id" TEXT NOT NULL,
    "user_id" TEXT,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "chat_bots_update_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "detail" JSONB,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handled_at" TIMESTAMP(3),
    CONSTRAINT "chat_bots_updates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_bots_updates_channel_id_chat_id_status_idx" ON "chat_bots_updates"("channel_id", "chat_id", "status");

-- CreateIndex
CREATE INDEX "chat_bots_updates_status_received_at_idx" ON "chat_bots_updates"("status", "received_at");

-- CreateIndex
CREATE INDEX "chat_bots_updates_received_at_idx" ON "chat_bots_updates"("received_at");

-- CreateIndex
CREATE INDEX "chat_bots_updates_user_id_idx" ON "chat_bots_updates"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_bots_updates_channel_id_update_id_key" ON "chat_bots_updates"("channel_id", "update_id");
