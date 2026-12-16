-- Three columns for a gateway that reports delivery only when asked (M80 T80.17).
-- All nullable or defaulted: no row is rewritten and no existing attempt changes.
ALTER TABLE "notification_attempts" ADD COLUMN     "provider_message_id" TEXT,
ADD COLUMN     "receipt_checks" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "receipt_next_check_at" TIMESTAMP(3);
