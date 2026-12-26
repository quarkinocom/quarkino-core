-- depends-on: 00000000000000_baseline
-- At most one default currency, held by the database (#348). Two made the default at
-- the same moment both stayed: each demoted the old one and neither saw the other.
-- Repair first: where two or more are marked, the one the instance prices in already
-- (active before inactive, then the order every reader uses) keeps it.
UPDATE "currencies" c
SET "is_default" = false
WHERE c."is_default" = true
  AND c."code" <> (
    SELECT d."code" FROM "currencies" d
    WHERE d."is_default" = true
    ORDER BY d."is_active" DESC, d."sort_order" ASC, d."code" ASC
    LIMIT 1
  );

-- lock-ok: currencies holds a handful of rows, so the build is brief.
CREATE UNIQUE INDEX "currencies_one_default" ON "currencies" ("is_default") WHERE "is_default" = true;
