-- F-402: one live entry per translation group and language, held by the database (the next migration).
-- Repair first: where a group holds two live entries of one language, the earliest keeps the group and
-- each later one is detached into a group of its own, as an unlink does. Nothing is deleted.
UPDATE "entries" e
SET "translation_group_id" = gen_random_uuid()::text
WHERE e."deleted_at" IS NULL
  AND EXISTS (
    SELECT 1 FROM "entries" o
    WHERE o."deleted_at" IS NULL
      AND o."translation_group_id" = e."translation_group_id"
      AND o."locale" = e."locale"
      AND (o."created_at", o."id") < (e."created_at", e."id")
  );
