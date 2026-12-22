-- F-463: at most one default customer group, held by the database.
-- Repair first: where two or more rows are marked default, the strongest keeps it
-- (highest sort order, then the smaller key: the order the storefront already reads).
UPDATE "customer_groups" g
SET "is_default" = false
WHERE g."is_default" = true
  AND g."id" <> (
    SELECT d."id" FROM "customer_groups" d
    WHERE d."is_default" = true
    ORDER BY d."sort_order" DESC, d."key" ASC
    LIMIT 1
  );

-- lock-ok: customer_groups holds a handful of rows (the shop's tiers), so the build is brief.
CREATE UNIQUE INDEX "customer_groups_one_default" ON "customer_groups" ("is_default") WHERE "is_default" = true;
