-- Which invoices' buyers have been told that they are overdue. A scheduled job tells them from this
-- release on; no release before it did.
CREATE TABLE "invoice_overdue_notices" (
    "document_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoice_overdue_notices_pkey" PRIMARY KEY ("document_id")
);

ALTER TABLE "invoice_overdue_notices" ADD CONSTRAINT "invoice_overdue_notices_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An invoice that fell due before the upgrade counts as told, so that the upgrade writes to nobody.
INSERT INTO "invoice_overdue_notices" ("document_id")
SELECT "id" FROM "legal_documents"
WHERE "kind" = 'INVOICE' AND "due_at" > "issued_at" AND "due_at" < (now() AT TIME ZONE 'UTC');
