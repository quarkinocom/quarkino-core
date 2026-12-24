-- depends-on: 20270108110002_commerce__tax_class_is_active
-- #222: a shipping zone has a key, as a tax zone does, so the panel can name the
-- shipped ones in the reader's language.
--
-- The key of a stored zone is written from its name the way a new zone's is when
-- none is given (`zoneKeyFrom`): "European Union" becomes `european_union`, which
-- is also the key the shop recipe gives it. A second zone of one name, and a name
-- with no latin letter or digit, take the row's own id after it, which nothing
-- else can hold.
ALTER TABLE "shipping_zones" ADD COLUMN "key" TEXT;

UPDATE "shipping_zones" AS z
SET "key" = CASE
    WHEN k.slug = '' THEN 'zone_' || z."id"
    WHEN k.place > 1 THEN k.slug || '_' || z."id"
    ELSE k.slug
  END
FROM (
  SELECT s."id", s.slug,
         row_number() OVER (PARTITION BY s.slug ORDER BY s."created_at", s."id") AS place
  FROM (
    SELECT "id", "created_at",
           trim(BOTH '_' FROM left(
             trim(BOTH '_' FROM regexp_replace(lower("name"), '[^a-z0-9]+', '_', 'g')), 38
           )) AS slug
    FROM "shipping_zones"
  ) AS s
) AS k
WHERE k."id" = z."id";

-- A default in the database, so the previous version can still make a zone while
-- the new one rolls out.
ALTER TABLE "shipping_zones" ALTER COLUMN "key" SET DEFAULT (gen_random_uuid())::text;
ALTER TABLE "shipping_zones" ALTER COLUMN "key" SET NOT NULL;

CREATE UNIQUE INDEX "shipping_zones_key_key" ON "shipping_zones"("key");
