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

export const CANNOT_EXPRESS: readonly CannotExpressEntry[] = [
  {
    object: "entries.requires_entitlement",
    statement:
      /^(?:--[^\n]*\n)*ALTER TABLE "entries" ALTER COLUMN "requires_entitlement" DROP DEFAULT$/,
    reason:
      "a generated column, `GENERATED ALWAYS AS (data ->> 'requires_entitlement') STORED`, in " +
      "the baseline's raw section. Prisma has no syntax for one, reads its expression as a default, and would " +
      "drop it; the schema declares the field only so the client can filter on it",
  },
];
