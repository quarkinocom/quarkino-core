-- F-336: a reviewer's rejection of machine text is recorded on the machine mark, so the
-- review queue can show it: when, by whom, and the optional reason.
ALTER TABLE "entry_field_origins" ADD COLUMN "rejected_at" TIMESTAMP(3);
ALTER TABLE "entry_field_origins" ADD COLUMN "rejected_by_id" TEXT;
ALTER TABLE "entry_field_origins" ADD COLUMN "rejection_reason" TEXT;
