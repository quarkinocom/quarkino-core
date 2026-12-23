-- Divisions gain a stable source key, the pack that wrote them, a retired flag
-- and a normalised search text with a trigram index (docs/proposals/divisions-packs.md,
-- steps 1 and 2).
--
-- pg_trgm is a trusted extension (PostgreSQL 13 and later), so the database
-- owner the migrations run as may create it without being a superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- AlterTable
ALTER TABLE "divisions" ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "pack_key" TEXT,
ADD COLUMN     "search_text" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "source_key" TEXT;

-- CreateIndex
-- lock-ok: divisions holds the kernel's places, about 1,500 rows, when this runs (packs come after it), so the build is brief.
CREATE UNIQUE INDEX "divisions_source_key_key" ON "divisions"("source_key");

-- CreateIndex
-- lock-ok: divisions holds the kernel's places, about 1,500 rows, when this runs (packs come after it), so the build is brief.
CREATE INDEX "divisions_pack_key_idx" ON "divisions"("pack_key");

-- The one normaliser, for the stored text and for a query alike, so the two
-- can never disagree about what a letter is.
--
--   1. NFD, so an accent or an Arabic-script mark becomes its own character:
--      "Tehrān" is "Tehra" + U+0304, "آ" is "ا" + U+0653, "أ" is "ا" + U+0654.
--   2. lower(); accented capitals are ASCII after step 1, so this holds even
--      on a database whose ctype is "C".
--   3. Drop the marks: Latin combining (U+0300-036F), Arabic harakat and
--      superscript alef (U+064B-065F, U+0670), Quranic marks (U+06D6-06ED).
--   4. Fold the letters people type for one another: Arabic yeh and alef
--      maksura to Persian yeh, Arabic kaf to Persian keheh, teh marbuta and
--      ae to heh; Persian and Arabic-Indic digits to ASCII.
--   5. Drop every space, ZWNJ, ZWJ, tatweel, soft hyphen and punctuation, so
--      "شاهین شهر", "شاهین‌شهر" and "شاهینشهر" are one name. `%`, `_` and `\`
--      are punctuation, so a normalised query never carries a LIKE wildcard.
CREATE OR REPLACE FUNCTION division_search_normalise(p_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $function$
  SELECT regexp_replace(
    translate(
      regexp_replace(
        lower(normalize(coalesce(p_value, ''), NFD)),
        '[\u0300-\u036f\u064b-\u065f\u0670\u06d6-\u06ed]',
        '',
        'g'
      ),
      'يىكةەۃ۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
      'ییکههه01234567890123456789'
    ),
    '[[:space:][:punct:]\u200b-\u200f\u0640\u00ad\u060c\u061b\u061f\u066a-\u066c\u06d4]',
    '',
    'g'
  );
$function$;

-- A division's search text: its own name, then each translated name, each
-- normalised, joined by "|". The separator is punctuation, which the
-- normaliser strips from a query, so a match can never span two names.
CREATE OR REPLACE FUNCTION division_search_text_of(p_id TEXT, p_name TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
AS $function$
  SELECT division_search_normalise(p_name) || coalesce(
    (
      SELECT '|' || string_agg(division_search_normalise(t."value"), '|' ORDER BY t."locale")
        FROM "translations" t
       WHERE t."entity_type" = 'division' AND t."entity_id" = p_id AND t."field" = 'name'
    ),
    ''
  );
$function$;

CREATE OR REPLACE FUNCTION divisions_search_text_update()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_text := division_search_text_of(NEW.id, NEW.name);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS divisions_search_text_trg ON "divisions";
CREATE TRIGGER divisions_search_text_trg
  BEFORE INSERT OR UPDATE OF name, search_text ON "divisions"
  FOR EACH ROW EXECUTE FUNCTION divisions_search_text_update();

-- A translated name changes the division's search text, whoever wrote it: the
-- panel, the reference sync, a pack or an import. Statement-level, over the
-- transition tables, so a pack writing thousands of names in one statement
-- updates each division once rather than once per row.
CREATE OR REPLACE FUNCTION translations_division_search_text_refresh()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE "divisions" d
       SET search_text = division_search_text_of(d.id, d.name)
     WHERE d.id IN (
       SELECT n.entity_id FROM new_rows n WHERE n.entity_type = 'division' AND n.field = 'name'
     );
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE "divisions" d
       SET search_text = division_search_text_of(d.id, d.name)
     WHERE d.id IN (
       SELECT o.entity_id FROM old_rows o WHERE o.entity_type = 'division' AND o.field = 'name'
     );
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS translations_division_search_ins ON "translations";
CREATE TRIGGER translations_division_search_ins
  AFTER INSERT ON "translations"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION translations_division_search_text_refresh();

DROP TRIGGER IF EXISTS translations_division_search_upd ON "translations";
CREATE TRIGGER translations_division_search_upd
  AFTER UPDATE ON "translations"
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION translations_division_search_text_refresh();

DROP TRIGGER IF EXISTS translations_division_search_del ON "translations";
CREATE TRIGGER translations_division_search_del
  AFTER DELETE ON "translations"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION translations_division_search_text_refresh();

-- Backfill every division that exists, then the index over the result.
UPDATE "divisions" SET search_text = division_search_text_of(id, name);

-- CreateIndex
-- lock-ok: divisions holds the kernel's places, about 1,500 rows, when this runs (packs come after it), so the build is brief.
CREATE INDEX "divisions_search_text_trgm_idx" ON "divisions" USING GIN ("search_text" gin_trgm_ops);

ANALYZE "divisions";
