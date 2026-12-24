-- A form submission may carry a phone number and no email: a visitor who gave
-- only a phone, or an account that has none. Dropping NOT NULL rewrites
-- nothing.
ALTER TABLE "form_submissions" ALTER COLUMN "contact_email" DROP NOT NULL;

-- The floor beneath the service's refusal: a submission names a way to reach
-- its sender. NOT VALID, then VALIDATE: the check of the rows already there
-- takes a lighter lock than ADD CONSTRAINT alone, and every one has an email.
ALTER TABLE "form_submissions"
  ADD CONSTRAINT "form_submissions_contact_present"
  CHECK ("contact_email" IS NOT NULL OR "contact_phone" IS NOT NULL) NOT VALID;
ALTER TABLE "form_submissions" VALIDATE CONSTRAINT "form_submissions_contact_present";
