/**
 * What `db:check` sets aside, and why (M73 T73.3). Each entry by name with its
 * reason, so an exception is a decision somebody can read:
 *
 * - {@link CANNOT_EXPRESS}: objects the migrations create and Prisma's schema
 *   has no way to declare. Invariant 2 sets their statements aside. Permanent.
 * - Invariant 8's exceptions are `REFERENCE_EXCEPTIONS`
 *   (`src/data/models/references.ts`), the one list the schema's check and
 *   this one both read.
 *
 * A third list excused 49 breaches in migrations of the old chain, and failed
 * the check once its migration was gone. The squash removed them all
 * (M73 T73.6), and the list with them: nothing is excused for being old.
 */

export interface CannotExpressEntry {
  /** The database object, as the diff names it. */
  object: string;
  /** Matches the diff's statement about it. */
  statement: RegExp;
  reason: string;
}

/**
 * Prisma puts every column of one table in one statement, so the generated ones
 * share a pattern: two the schema declares, whose expression it would drop, and
 * one it does not, which it would drop whole.
 */
const ENTRIES_GENERATED_CLAUSE =
  '(?:ALTER COLUMN "(?:requires_entitlement|early_access_until)" DROP DEFAULT|DROP COLUMN "search_text")';
const ENTRIES_GENERATED = new RegExp(
  `^(?:--[^\\n]*\\n)*ALTER TABLE "entries" ${ENTRIES_GENERATED_CLAUSE}(?:,\\s*${ENTRIES_GENERATED_CLAUSE})*$`,
);

export const CANNOT_EXPRESS: readonly CannotExpressEntry[] = [
  {
    object: "entries.requires_entitlement",
    statement: ENTRIES_GENERATED,
    reason:
      "a generated column, `GENERATED ALWAYS AS (data ->> 'requires_entitlement') STORED`, in " +
      "the baseline's raw section. Prisma has no syntax for one, reads its expression as a default, and would " +
      "drop it; the schema declares the field only so the client can filter on it",
  },
  {
    object: "entries.early_access_until",
    statement: ENTRIES_GENERATED,
    reason:
      "a generated column (#336), for the same reason: the early-access window as the document writes it, " +
      "which every public list asks for",
  },
  {
    object: "entries.search_text",
    statement: ENTRIES_GENERATED,
    reason:
      "a generated column (#297), and the one the schema leaves out: only the catalogue's raw SQL " +
      "compares it, and a declared field would be read into every entry the client returns",
  },
];
