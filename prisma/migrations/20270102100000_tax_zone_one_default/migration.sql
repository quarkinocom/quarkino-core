-- F-501: at most one default tax zone, held by the database.
-- Repair first: where two or more zones are marked default, the one that wins a tie
-- (highest priority, then the smaller key: the order the resolver already reads them in) keeps it.
UPDATE "tax_zones" z
SET "is_default" = false
WHERE z."is_default" = true
  AND z."id" <> (
    SELECT d."id" FROM "tax_zones" d
    WHERE d."is_default" = true
    ORDER BY d."priority" DESC, d."key" ASC
    LIMIT 1
  );

-- lock-ok: tax_zones holds a handful of rows (the shop's tax regions), so the build is brief.
CREATE UNIQUE INDEX "tax_zones_one_default" ON "tax_zones" ("is_default") WHERE "is_default" = true;
