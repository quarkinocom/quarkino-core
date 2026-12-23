-- #174: what a gateway's return named that a later re-check needs to ask the
-- bank again (Mellat's SaleReferenceId, Saman's RefNum). Nullable, no default:
-- adding it rewrites nothing.
ALTER TABLE "payment_transactions" ADD COLUMN "return_fields" JSONB;
