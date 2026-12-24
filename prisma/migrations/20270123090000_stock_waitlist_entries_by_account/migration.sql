-- A signed-in customer may wait for a product with no email address of their own (an account made
-- by a phone number): the account is the recipient, told by text and inbox. The address stays the
-- key for everybody who has one, so no existing row changes.
ALTER TABLE "stock_waitlist_entries" ALTER COLUMN "email" DROP NOT NULL;

-- One row per account and unit among the rows with no address; the rows with one keep their own
-- unique pair (product_unit_id, email). No row has a null address before this migration, so the
-- index cannot meet a duplicate.
-- lock-ok: built on a new predicate no existing row matches, and the table holds standing requests only.
CREATE UNIQUE INDEX "stock_waitlist_entries_one_per_account_without_email" ON "stock_waitlist_entries" ("product_unit_id", "user_id") WHERE "email" IS NULL;
