-- F-170: a deposit bought at a store keeps the store's id for the product as it was
-- when the deposit was opened. A deposit already open has none stored and is verified
-- against the product's id as it is now, as it always was.
ALTER TABLE "wallet_deposits" ADD COLUMN "provider_product_id" TEXT;
