-- F-279: "at most one default address per person" is held by the database.
-- Repair first: where two or more rows claim the default, only the most recently
-- updated one keeps it.
UPDATE "addresses" a
SET "is_default" = false
WHERE a."is_default"
  AND EXISTS (
    SELECT 1 FROM "addresses" b
    WHERE b."user_id" = a."user_id"
      AND b."is_default"
      AND (b."updated_at", b."id") > (a."updated_at", a."id")
  );

CREATE UNIQUE INDEX "addresses_one_default_per_user" ON "addresses" ("user_id") WHERE "is_default";
