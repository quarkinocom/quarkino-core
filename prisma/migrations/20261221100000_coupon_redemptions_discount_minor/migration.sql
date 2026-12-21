-- F-113: what each code took off its order, so one of several can be released.
--
-- Nullable and without a default: no rewrite of the table, and a claim older
-- than the column says "not recorded" instead of zero.
ALTER TABLE "coupon_redemptions" ADD COLUMN "discount_minor" INTEGER;
