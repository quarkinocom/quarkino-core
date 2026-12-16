-- depends-on: 20261012062831_push_devices_by_transport
-- What a payment attempt remembers since M81 T81.8: the payment method the
-- payer chose, and what an operator must look at before it can settle (a
-- message key). Both nullable, with no default: no row is rewritten. One
-- statement, so it is applied whole or not at all.
ALTER TABLE "payment_transactions" ADD COLUMN     "method_key" TEXT,
ADD COLUMN     "ops_flag" TEXT;
