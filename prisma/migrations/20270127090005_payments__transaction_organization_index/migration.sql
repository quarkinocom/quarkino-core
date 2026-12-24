-- depends-on: 20270127090004_commerce__order_payments_organization
-- An organisation's own payments, newest first. Alone in its migration, so it is built
-- without blocking a payment.
CREATE INDEX CONCURRENTLY "payment_transactions_organization_id_created_at_idx" ON "payment_transactions"("organization_id", "created_at");
