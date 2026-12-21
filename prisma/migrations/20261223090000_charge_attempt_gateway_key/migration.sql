-- F-155: a renewal retried after an error asks the gateway with the key of the attempt
-- that errored, so a charge that was taken but never answered is not taken again. A
-- null key means the attempt asks with its own idempotency_key, as every attempt did.
ALTER TABLE "subscription_charge_attempts" ADD COLUMN "gateway_key" TEXT;
