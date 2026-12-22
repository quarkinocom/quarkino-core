-- F-448: the language a lead was written in, so the reply is mailed in it.
ALTER TABLE "form_submissions" ADD COLUMN "locale" TEXT;
