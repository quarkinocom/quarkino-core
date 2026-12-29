-- #66: a map pin and a second phone on a saved address. Nullable columns, so nothing
-- is rewritten and the release before, which does not know them, keeps writing.
ALTER TABLE "addresses"
  ADD COLUMN "second_phone" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION;

-- lock-ok: every row passes, the columns being new and empty, and an address book is small.
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_location_pair" CHECK (
  ("latitude" IS NULL AND "longitude" IS NULL)
  OR ("latitude" IS NOT NULL AND "longitude" IS NOT NULL
      AND "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180)
);
