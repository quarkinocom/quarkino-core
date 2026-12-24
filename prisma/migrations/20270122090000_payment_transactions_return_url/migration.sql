-- #281: the page a client named for the payer's return after the gateway.
-- A nullable column with no default: no table rewrite.
ALTER TABLE "payment_transactions" ADD COLUMN "return_url" TEXT;
