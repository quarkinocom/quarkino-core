-- Iran's ISO 3166-2 codes, renumbered on 2020-11-24, moved to today's numbering
-- on an existing instance. The vendored extract (src/services/reference/data/geo.json)
-- carried the older edition, in which IR-07 is Tehran; today IR-07 is Fars and
-- Tehran is IR-23. The same table is in scripts/geo/build-geo-seed.mjs.
--
-- ONE statement, so it applies whole or not at all: `migrate deploy` runs a file
-- statement by statement, and a half-applied renumbering cannot be told from a
-- whole one afterwards. It runs only on an instance that still has the old
-- numbering, recognised by IR-32 (Alborz) or IR-61 (North Khorasan), codes the
-- old edition has and today's does not. A fresh install, or a second run, finds
-- neither and changes nothing.
--
-- It moves every place a code is kept: the province rows, the reference-data
-- ledger's keys for them, the shipping and tax zones' region lists, and the
-- `regions` of a shipping method's destination rule. An order's frozen address
-- is a record of what was, and is left as it is.
DO $$
DECLARE
  old_numbering boolean;
BEGIN
  CREATE TEMP TABLE iran_iso_map (old_code text PRIMARY KEY, new_code text NOT NULL) ON COMMIT DROP;
  INSERT INTO iran_iso_map (old_code, new_code) VALUES
    ('IR-01', 'IR-03'), ('IR-02', 'IR-04'), ('IR-03', 'IR-24'), ('IR-04', 'IR-10'),
    ('IR-05', 'IR-16'), ('IR-06', 'IR-18'), ('IR-07', 'IR-23'), ('IR-08', 'IR-14'),
    ('IR-10', 'IR-06'), ('IR-11', 'IR-19'), ('IR-12', 'IR-20'), ('IR-13', 'IR-11'),
    ('IR-14', 'IR-07'), ('IR-15', 'IR-08'), ('IR-16', 'IR-12'), ('IR-17', 'IR-05'),
    ('IR-18', 'IR-17'), ('IR-19', 'IR-01'), ('IR-20', 'IR-15'), ('IR-21', 'IR-02'),
    ('IR-22', 'IR-00'), ('IR-23', 'IR-22'), ('IR-24', 'IR-13'), ('IR-25', 'IR-21'),
    ('IR-26', 'IR-25'), ('IR-27', 'IR-27'), ('IR-28', 'IR-26'), ('IR-29', 'IR-29'),
    ('IR-30', 'IR-09'), ('IR-32', 'IR-30'), ('IR-61', 'IR-28');

  SELECT EXISTS (
    SELECT 1 FROM "divisions" province
    JOIN "divisions" country ON country."id" = province."parent_id"
    WHERE country."country_code" = 'IR'
      AND province."level" = 'PROVINCE'
      AND province."iso_code" IN ('IR-32', 'IR-61')
  ) INTO old_numbering;

  IF NOT old_numbering THEN
    RETURN;
  END IF;

  -- The province rows. One UPDATE reads every old value before it writes, so
  -- codes that trade places (IR-07 and IR-14) move together.
  UPDATE "divisions" province
  SET "iso_code" = map.new_code
  FROM iran_iso_map map, "divisions" country
  WHERE country."id" = province."parent_id"
    AND country."country_code" = 'IR'
    AND province."level" = 'PROVINCE'
    AND province."iso_code" = map.old_code;

  -- The ledger keys the sync wrote them under, through a prefix first, because
  -- (definition, row_key) is unique and a key may be another's old one.
  UPDATE "reference_data_ledger"
  SET "row_key" = 'iran-iso-move:' || "row_key"
  WHERE "definition" = 'reference.divisions'
    AND substring("row_key" FROM 10) IN (SELECT old_code FROM iran_iso_map)
    AND "row_key" LIKE 'PROVINCE:IR-%';
  UPDATE "reference_data_ledger" ledger
  SET "row_key" = 'PROVINCE:' || map.new_code
  FROM iran_iso_map map
  WHERE ledger."definition" = 'reference.divisions'
    AND ledger."row_key" = 'iran-iso-move:PROVINCE:' || map.old_code;

  -- Zones keep codes as text, in order; each code is mapped in place.
  UPDATE "shipping_zones"
  SET "region_codes" = ARRAY(
    SELECT COALESCE(map.new_code, code.value)
    FROM unnest("region_codes") WITH ORDINALITY AS code(value, position)
    LEFT JOIN iran_iso_map map ON map.old_code = upper(code.value)
    ORDER BY code.position
  )
  WHERE EXISTS (
    SELECT 1 FROM unnest("region_codes") AS code(value)
    JOIN iran_iso_map map ON map.old_code = upper(code.value)
  );

  UPDATE "tax_zones"
  SET "region_codes" = ARRAY(
    SELECT COALESCE(map.new_code, code.value)
    FROM unnest("region_codes") WITH ORDINALITY AS code(value, position)
    LEFT JOIN iran_iso_map map ON map.old_code = upper(code.value)
    ORDER BY code.position
  )
  WHERE EXISTS (
    SELECT 1 FROM unnest("region_codes") AS code(value)
    JOIN iran_iso_map map ON map.old_code = upper(code.value)
  );

  -- A shipping method's rules: `[{ "type": "destination", "config": { "regions": [...] } }, ...]`.
  UPDATE "shipping_methods" method
  SET "rules" = (
    SELECT jsonb_agg(
      CASE
        WHEN rule.value ->> 'type' = 'destination'
          AND jsonb_typeof(rule.value -> 'config' -> 'regions') = 'array'
        THEN jsonb_set(
          rule.value,
          '{config,regions}',
          COALESCE((
            SELECT jsonb_agg(to_jsonb(COALESCE(map.new_code, region.value)) ORDER BY region.position)
            FROM jsonb_array_elements_text(rule.value -> 'config' -> 'regions')
              WITH ORDINALITY AS region(value, position)
            LEFT JOIN iran_iso_map map ON map.old_code = upper(region.value)
          ), '[]'::jsonb)
        )
        ELSE rule.value
      END
      ORDER BY rule.position
    )
    FROM jsonb_array_elements(method."rules") WITH ORDINALITY AS rule(value, position)
  )
  WHERE jsonb_typeof(method."rules") = 'array'
    AND jsonb_array_length(method."rules") > 0
    AND method."rules"::text ILIKE '%ir-%';
END
$$;
