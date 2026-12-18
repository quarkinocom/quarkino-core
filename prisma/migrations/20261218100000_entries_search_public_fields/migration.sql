-- F-653: the search index holds only what the public may read.
--
-- `entries.search_vector` was built from every string in `data`, and the public
-- `/search` snippet from every value of `data`. A field whose assignment names a
-- `read_permission` is removed from every public entry response, so a public
-- search could find an entry by a word that lived only in that field (an oracle)
-- and read the words around it in the snippet (a disclosure).
--
-- The rule is `unreadableKeys(specs, PUBLIC_FIELD_ACCESS)` in
-- `src/services/fields/permission.ts`: a field with a read permission is
-- withheld, and so is a computed field that reads a withheld one, transitively.
-- The public holds no permission, so the SQL needs no permission catalogue. A
-- parity test (`test/integration/search-entry-vector.test.ts`) runs one corpus
-- through both definitions.

-- The keys of a content type's fields that the public may not read.
--
-- The computed closure reads every `field` key at any depth of `computed`, which
-- is a superset of what `parseComputation` accepts: a malformed computation is
-- withheld here and shown by the read, the safe direction for an index.
CREATE OR REPLACE FUNCTION content_public_withheld_keys(p_content_type_id TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
  withheld TEXT[];
  grown TEXT[];
BEGIN
  SELECT coalesce(array_agg(d."key"), '{}')
    INTO withheld
    FROM "content_type_fields" a
    JOIN "content_field_definitions" d ON d."id" = a."field_id"
   WHERE a."content_type_id" = p_content_type_id
     AND a."read_permission" IS NOT NULL;

  LOOP
    SELECT coalesce(array_agg(DISTINCT d."key"), '{}')
      INTO grown
      FROM "content_type_fields" a
      JOIN "content_field_definitions" d ON d."id" = a."field_id"
     WHERE a."content_type_id" = p_content_type_id
       AND a."computed" IS NOT NULL
       AND NOT (d."key" = ANY (withheld))
       AND EXISTS (
         SELECT 1
           FROM jsonb_path_query(a."computed", 'lax $.**.field') AS input(v)
          WHERE jsonb_typeof(input.v) = 'string'
            AND (input.v #>> '{}') = ANY (withheld)
       );
    EXIT WHEN cardinality(grown) = 0;
    withheld := withheld || grown;
  END LOOP;

  RETURN withheld;
END;
$function$;

-- An entry's `data` as the public reads it: the withheld keys removed.
CREATE OR REPLACE FUNCTION content_public_search_data(p_content_type_id TEXT, p_data JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
AS $function$
  SELECT coalesce(p_data, '{}'::jsonb) - content_public_withheld_keys(p_content_type_id);
$function$;

-- The one definition of an entry's vector, for the trigger and for a rebuild.
CREATE OR REPLACE FUNCTION entries_search_vector_of(
  p_locale TEXT,
  p_title TEXT,
  p_content_type_id TEXT,
  p_data JSONB,
  p_seo JSONB
)
RETURNS tsvector
LANGUAGE plpgsql
STABLE
AS $function$
DECLARE
  cfg regconfig := content_search_config(p_locale);
BEGIN
  RETURN
    setweight(to_tsvector(cfg, coalesce(p_title, '')), 'A') ||
    setweight(jsonb_to_tsvector(cfg, content_public_search_data(p_content_type_id, p_data), '["string"]'), 'C') ||
    setweight(
      to_tsvector(
        cfg,
        coalesce(p_seo ->> 'metaTitle', '') || ' ' || coalesce(p_seo ->> 'metaDescription', '')
      ),
      'D'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.entries_search_vector_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_vector :=
    entries_search_vector_of(NEW.locale, NEW.title, NEW.content_type_id, NEW.data, NEW.seo);
  RETURN NEW;
END;
$function$;

-- The type an entry belongs to decides what is withheld, so a move between types
-- rebuilds the vector as well.
DROP TRIGGER IF EXISTS entries_search_vector_trg ON public.entries;
CREATE TRIGGER entries_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, slug, data, seo, locale, content_type_id ON public.entries
  FOR EACH ROW EXECUTE FUNCTION entries_search_vector_update();

-- A change to what a type withholds rebuilds that type's vectors, in the same
-- transaction. Without it, restricting a field leaves every entry written
-- before the restriction findable by that field until someone edits it.
--
-- Synchronous on purpose: a worker job would leave a window in which the field
-- is already withheld from the read and still matched by the search. The cost is
-- one UPDATE of the type's entries, paid only when a read permission or a
-- computation is set, changed or removed, which is a schema edit, not traffic.
CREATE OR REPLACE FUNCTION content_type_fields_search_reindex()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  type_id TEXT := coalesce(NEW."content_type_id", OLD."content_type_id");
BEGIN
  UPDATE "entries" e
     SET "search_vector" = entries_search_vector_of(e."locale", e."title", e."content_type_id", e."data", e."seo")
   WHERE e."content_type_id" = type_id;
  IF TG_OP = 'UPDATE' AND OLD."content_type_id" IS DISTINCT FROM NEW."content_type_id" THEN
    UPDATE "entries" e
       SET "search_vector" = entries_search_vector_of(e."locale", e."title", e."content_type_id", e."data", e."seo")
     WHERE e."content_type_id" = OLD."content_type_id";
  END IF;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER content_type_fields_search_reindex_upd
  AFTER UPDATE OF read_permission, computed, field_id, content_type_id ON public.content_type_fields
  FOR EACH ROW
  WHEN (
    OLD.read_permission IS DISTINCT FROM NEW.read_permission
    OR OLD.computed IS DISTINCT FROM NEW.computed
    OR OLD.field_id IS DISTINCT FROM NEW.field_id
    OR OLD.content_type_id IS DISTINCT FROM NEW.content_type_id
  )
  EXECUTE FUNCTION content_type_fields_search_reindex();

CREATE TRIGGER content_type_fields_search_reindex_ins
  AFTER INSERT ON public.content_type_fields
  FOR EACH ROW
  WHEN (NEW.read_permission IS NOT NULL OR NEW.computed IS NOT NULL)
  EXECUTE FUNCTION content_type_fields_search_reindex();

CREATE TRIGGER content_type_fields_search_reindex_del
  AFTER DELETE ON public.content_type_fields
  FOR EACH ROW
  WHEN (OLD.read_permission IS NOT NULL OR OLD.computed IS NOT NULL)
  EXECUTE FUNCTION content_type_fields_search_reindex();

-- Rows already indexed: rebuild every entry of a type that withholds anything
-- or computes anything. The other types' vectors are already what the new
-- definition would produce.
UPDATE "entries" e
   SET "search_vector" = entries_search_vector_of(e."locale", e."title", e."content_type_id", e."data", e."seo")
 WHERE e."content_type_id" IN (
   SELECT DISTINCT a."content_type_id"
     FROM "content_type_fields" a
    WHERE a."read_permission" IS NOT NULL OR a."computed" IS NOT NULL
 );

ANALYZE "entries";
