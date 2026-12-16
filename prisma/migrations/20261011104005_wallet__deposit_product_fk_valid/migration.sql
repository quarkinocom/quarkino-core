-- depends-on: 20261011104004_wallet__deposit_purchase_index
-- Proves the key added NOT VALID four migrations ago. It reads the table and blocks no write.
ALTER TABLE "wallet_deposits" VALIDATE CONSTRAINT "wallet_deposits_product_id_fkey";
