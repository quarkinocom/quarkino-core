-- F-186: a download grant names the file it was minted for, not only its position.
--
-- An album's items are found by index, and the index moves when the album is
-- reordered, so a link that was sold or mailed for one file redirected to another.
-- The column is nullable and has no foreign key: a grant minted before this
-- migration is matched by position, as it always was, and a deleted asset leaves a
-- grant that answers "not found" rather than taking the grant with it.
ALTER TABLE "download_grants" ADD COLUMN "asset_id" TEXT;

-- Backfill from what each grant points at today. Where the position no longer
-- holds an asset the column stays null and the grant is matched by position.
UPDATE "download_grants" AS g
   SET "asset_id" = s."asset_id"
  FROM (
    SELECT d."id",
           CASE jsonb_typeof(e."data" -> d."field_key" -> d."item_index")
             WHEN 'string' THEN NULLIF(BTRIM(e."data" -> d."field_key" ->> d."item_index"), '')
             WHEN 'object' THEN NULLIF(BTRIM(e."data" -> d."field_key" -> d."item_index" ->> 'assetId'), '')
           END AS "asset_id"
      FROM "download_grants" d
      JOIN "entries" e ON e."id" = d."entry_id"
     WHERE jsonb_typeof(e."data" -> d."field_key") = 'array'
  ) AS s
 WHERE g."id" = s."id"
   AND s."asset_id" IS NOT NULL;
