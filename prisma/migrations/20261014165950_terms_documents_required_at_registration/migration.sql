-- A document can be required when an account is created (#1377): every
-- sign-in door that makes an account takes its acceptance and writes it with
-- the user. False for every existing document, so nothing an instance has
-- written changes meaning; a constant default adds the column without
-- rewriting the table, which holds as many rows as an instance has documents.
ALTER TABLE "terms_documents" ADD COLUMN     "required_at_registration" BOOLEAN NOT NULL DEFAULT false;
