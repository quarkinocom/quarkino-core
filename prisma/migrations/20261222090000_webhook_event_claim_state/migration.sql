-- F-162: a webhook claim carries when it was taken and whether it was finished.
--
-- A delivery that died between the claim and the end of its handler left a row
-- that said "handled", and every repeat was answered 200 and dropped. The claim
-- now has an age and an end; a claim never finished is retaken once it is older
-- than the stale window (see webhook-event.repository.ts).
ALTER TABLE "webhook_events" ADD COLUMN "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "webhook_events" ADD COLUMN "handled_at" TIMESTAMP(3);

-- Every row that exists was claimed by the old rule, which released the claim on a
-- throw: a row that is still there is one the handler returned from.
UPDATE "webhook_events" SET "claimed_at" = "created_at", "handled_at" = "created_at";
