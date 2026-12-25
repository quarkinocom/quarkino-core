-- depends-on: 20270203090005_payments__transaction_organization_index
-- Checks the rows there are, without blocking a write.
ALTER TABLE "payment_transactions" VALIDATE CONSTRAINT "payment_transactions_organization_id_fkey";
