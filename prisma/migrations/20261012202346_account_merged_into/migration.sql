-- M81 T81.12: the account an absorbed account was merged into. Nullable, with
-- no default, so no existing row is rewritten. A plain reference and not a
-- foreign key: an account that absorbed another is never removed.
ALTER TABLE "users" ADD COLUMN     "merged_into_id" TEXT;
