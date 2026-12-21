-- F-146: what an operator wrote when they vouched for a VAT number was stored as
-- the name the registry holds for it. The note has a column of its own.
ALTER TABLE "customer_tax_profiles" ADD COLUMN "vat_id_confirmation_note" TEXT;

-- No instance could have a registry's name until F-209 (nothing installed a
-- registry), so the name on a number confirmed by hand is always such a note.
UPDATE "customer_tax_profiles"
   SET "vat_id_confirmation_note" = "vat_id_registered_name",
       "vat_id_registered_name" = NULL
 WHERE "vat_id_validation_source" = 'manual'
   AND "vat_id_registered_name" IS NOT NULL;
