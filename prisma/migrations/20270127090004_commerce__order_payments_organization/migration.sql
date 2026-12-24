-- depends-on: 20270127090003_payments__transaction_organization
-- The payments made before the column, each given the organisation of its order. An order
-- is the only kind of record of the core that a payment is for and that belongs to an
-- organisation: a plan, a held piece and an invoice are paid through the order they are on,
-- and a wallet's top-up is the instance's and stays null.
UPDATE "payment_transactions" AS "payment"
SET "organization_id" = "order"."organization_id"
FROM "orders" AS "order"
WHERE "payment"."related_type" = 'order' AND "payment"."related_id" = "order"."id";

-- Nothing is left saying the instance's, or another's, that is an order's.
DO $$
DECLARE
  "wrong" BIGINT;
BEGIN
  SELECT count(*) INTO "wrong"
  FROM "payment_transactions" "payment"
  JOIN "orders" "order" ON "order"."id" = "payment"."related_id"
  WHERE "payment"."related_type" = 'order'
    AND "payment"."organization_id" IS DISTINCT FROM "order"."organization_id";
  IF "wrong" > 0 THEN
    RAISE EXCEPTION '% payment(s) do not carry the organisation of their order', "wrong";
  END IF;
END $$;

ANALYZE "payment_transactions";
