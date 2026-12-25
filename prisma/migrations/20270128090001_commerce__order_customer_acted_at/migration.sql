-- depends-on: 20270125090000_commerce__shipping_zone_key
-- When the account an order belongs to acted on it itself, signed in: it is what
-- shows that person to the operators of the order's organisation.
ALTER TABLE "orders" ADD COLUMN "customer_acted_at" TIMESTAMP(3);

-- The orders placed before: at the checkout by a signed-in account. A desk order
-- names its operator, and a guest's order keeps the hash of the guest's token
-- after it is joined to an account, so neither is taken for one. A desk order
-- its customer paid online is not found again here, and counts from the next
-- time they act.
UPDATE "orders"
SET "customer_acted_at" = "created_at"
WHERE "user_id" IS NOT NULL
  AND "created_by_admin_id" IS NULL
  AND "guest_token_hash" IS NULL
  AND "state_key" <> 'draft';

ANALYZE "orders";
