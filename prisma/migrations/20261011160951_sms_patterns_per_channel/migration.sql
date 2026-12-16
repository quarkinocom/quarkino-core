-- AlterEnum
ALTER TYPE "channel_type" ADD VALUE 'SMS_IPPANEL';

-- AlterTable
ALTER TABLE "notification_events" ADD COLUMN     "sms_form" TEXT NOT NULL DEFAULT 'either';

-- The one existing event that carries a code. A new installation declares it
-- `pattern`; an upgraded one is told the same, so a code is not sent as free
-- text through a gateway that expects a pattern. One row, by primary key. A
-- gateway with no notion of a pattern sends text whatever this says, so nothing
-- an upgraded instance sends today changes.
UPDATE "notification_events" SET "sms_form" = 'pattern' WHERE "key" = 'account.phone_change_confirm';

-- CreateTable
CREATE TABLE "notification_channel_patterns" (
    "id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "audience" "notification_audience" NOT NULL,
    "locale" TEXT NOT NULL,
    "pattern_ref" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notification_channel_patterns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notification_channel_patterns_event_key_idx" ON "notification_channel_patterns"("event_key");

-- CreateIndex
CREATE UNIQUE INDEX "notification_channel_patterns_channel_id_event_key_audience_key" ON "notification_channel_patterns"("channel_id", "event_key", "audience", "locale");

-- AddForeignKey
ALTER TABLE "notification_channel_patterns" ADD CONSTRAINT "notification_channel_patterns_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "notification_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_channel_patterns" ADD CONSTRAINT "notification_channel_patterns_event_key_fkey" FOREIGN KEY ("event_key") REFERENCES "notification_events"("key") ON DELETE CASCADE ON UPDATE CASCADE;
