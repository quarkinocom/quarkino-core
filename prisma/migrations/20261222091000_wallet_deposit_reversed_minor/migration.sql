-- F-163: a refund at the card gateway can be a part of what was paid, so a deposit
-- remembers how much of its credit has been taken back.
ALTER TABLE "wallet_deposits" ADD COLUMN "reversed_minor" INTEGER NOT NULL DEFAULT 0;

-- A deposit a store's refund already reversed was reversed whole.
UPDATE "wallet_deposits" SET "reversed_minor" = "amount_minor" WHERE "status" = 'REVERSED';
