-- depends-on: 00000000000000_baseline
-- An order may be placed by somebody with a phone and no email (#68). Every
-- statement here changes the catalogue only: a relaxed NOT NULL and a nullable
-- column without a default rewrite no row.
--
-- `orders.phone` is left null on the orders already there. The number on a
-- delivery address is the courier's to call, not a contact its buyer proved, so
-- copying it would write down something nobody said.
ALTER TABLE "orders" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "orders" ADD COLUMN "phone" TEXT;

-- NOT VALID, then VALIDATE: the check of the rows already there takes a lighter
-- lock than ADD CONSTRAINT alone, and every one of them has an email.
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_contact_present"
  CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL) NOT VALID;
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_contact_present";

-- A return copies its order's contact.
ALTER TABLE "claims" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "claims" ADD COLUMN "phone" TEXT;
ALTER TABLE "claims"
  ADD CONSTRAINT "claims_contact_present"
  CHECK ("email" IS NOT NULL OR "phone" IS NOT NULL) NOT VALID;
ALTER TABLE "claims" VALIDATE CONSTRAINT "claims_contact_present";

-- A purchase's download grant is found by its order. Only a captured lead is
-- found by its address. No CHECK: a deleted order leaves its grants behind with
-- a null "order_id", and a CHECK here would refuse that deletion.
ALTER TABLE "download_grants" ALTER COLUMN "email" DROP NOT NULL;

-- An invoice names the buyer's phone where it has no email to name.
ALTER TABLE "legal_documents" ADD COLUMN "buyer_phone" TEXT;
