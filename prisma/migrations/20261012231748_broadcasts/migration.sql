-- M81 T81.17: a broadcast, and the delivery's link to it.
--
-- `broadcasts` is new and empty. `notification_deliveries.broadcast_id` is a
-- nullable column with no default: no row is rewritten, and every delivery
-- already written is a message nobody broadcast. Its foreign key is added
-- NOT VALID, so it does not read the table under its lock; the next migration
-- but one validates it. The index on the column is built in the next
-- migration, CONCURRENTLY and alone.
-- AlterTable
ALTER TABLE "notification_deliveries" ADD COLUMN     "broadcast_id" TEXT;

-- CreateTable
CREATE TABLE "broadcasts" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "channel_kind" TEXT NOT NULL,
    "audience_key" TEXT NOT NULL,
    "audience_params" JSONB NOT NULL DEFAULT '{}',
    "content" JSONB NOT NULL,
    "message_class" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduled_at" TIMESTAMP(3),
    "created_by_id" TEXT NOT NULL,
    "sent_by_id" TEXT,
    "cancelled_by_id" TEXT,
    "fan_out_cursor" TEXT,
    "paced_until" TIMESTAMP(3),
    "fanned_out_at" TIMESTAMP(3),
    "failure" TEXT,
    "queued_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "broadcasts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "broadcasts_status_created_at_idx" ON "broadcasts"("status", "created_at");

-- CreateIndex
CREATE INDEX "broadcasts_created_at_idx" ON "broadcasts"("created_at");

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_broadcast_id_fkey" FOREIGN KEY ("broadcast_id") REFERENCES "broadcasts"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
