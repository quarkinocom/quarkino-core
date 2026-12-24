-- depends-on: 20270127090002_commerce__orders_organization_user_index
-- Whose money a payment is: the organisation of the record it pays for, null for the
-- instance's. Nullable with no default, so no row is rewritten here.
ALTER TABLE "payment_transactions" ADD COLUMN "organization_id" TEXT;

ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
