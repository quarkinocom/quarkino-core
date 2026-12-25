-- A search normaliser for any text, and the catalogue's search text of an entry.
--
-- `text_search_normalise` is `division_search_normalise` under a general name,
-- statement for statement, so a place and a product are matched by one rule:
--
--   1. NFD, so an accent or an Arabic-script mark becomes its own character.
--   2. lower().
--   3. Drop the marks: Latin combining, Arabic harakat and superscript alef,
--      Quranic marks.
--   4. Fold the letters people type for one another: Arabic yeh and alef
--      maksura to Persian yeh, Arabic kaf to Persian keheh, teh marbuta and ae
--      to heh; Persian and Arabic-Indic digits to ASCII.
--   5. Drop every space, ZWNJ, ZWJ, tatweel, soft hyphen and punctuation, so
--      "کیف چرمی", "کیف‌چرمی" and "كيف چرمي" are one text. `%`, `_` and `\`
--      are punctuation, so a normalised query never carries a LIKE wildcard.
--
-- Its own function rather than a call of the division one: that one belongs to
-- the places and is free to change with them, and an index built on it would go
-- stale the day it did.
CREATE OR REPLACE FUNCTION text_search_normalise(p_value TEXT)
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

-- What the catalogue's `search` matches an entry on: its title, its reference
-- and its tagline, each normalised, joined by "|". The separator is
-- punctuation, which the normaliser strips from a query, so a match never spans
-- two of them. An expression of the row's own columns, indexed below, rather
-- than a stored column: adding a column filled from every row rewrites the
-- table, and an expression index is built beside it without a write lock.
--
-- `SET search_path FROM CURRENT`: PostgreSQL builds an index, and ANALYZEs one,
-- under a search path of its own catalogue only, where the normaliser above is
-- not found by its bare name. The path the migration runs under is the
-- instance's schema, whichever it is, so the function keeps it.
CREATE OR REPLACE FUNCTION entries_search_text(p_title TEXT, p_data JSONB)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path FROM CURRENT
AS $function$
  SELECT text_search_normalise(p_title)
    || '|' || text_search_normalise(p_data ->> 'reference')
    || '|' || text_search_normalise(p_data ->> 'tagline');
$function$;
