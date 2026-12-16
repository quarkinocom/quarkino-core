import {
  decryptSecret,
  encryptSecret,
  isSecretEnvelope,
  scopedDigest,
} from "../../../lib/crypto/secret-box.js";

/**
 * A module's sensitive column, encrypted at rest and still findable (M80,
 * #1374). Part of the kernel's public entry.
 *
 * A module that stores a national id, a bank account or a document number
 * should not have it readable in a dump, a backup or a replica. The instance
 * already has a key and an authenticated cipher for its own secrets
 * (`lib/crypto/secret-box.ts`); this is that, offered to a module's columns, so
 * no module brings a cipher of its own.
 *
 * ## Two columns for one value
 *
 * An encrypted value cannot be searched: the same plaintext seals to a
 * different string every time, which is what makes it safe. So a value that
 * has to be FOUND (is this national id already registered?) is stored twice:
 *
 * - the **sealed** column: the envelope, opened only to show the value;
 * - the **lookup** column: a keyed hash of the normalised value, which is what
 *   a `WHERE` and a unique index use.
 *
 * This is the blind-index pattern (CipherSweet's design notes, "Building
 * searchable encrypted databases"; the OWASP Cryptographic Storage Cheat
 * Sheet's keyed hashing for lookups). What it gives is EXACT MATCH and nothing
 * else: no prefix, no range, no sort.
 *
 * ## What the lookup column gives away
 *
 * Equal values have equal hashes. Somebody who can read the table, and not the
 * key, learns which rows share a value and how often each occurs. For a value
 * that is unique per person that is nothing. For one with few possible values
 * (a gender, a city, a yes or no) it is most of the value: do not give such a
 * column a lookup, seal it and filter after opening.
 *
 * The hash is keyed per column, so the same number in two columns, or in two
 * modules, has two unrelated hashes and the tables cannot be joined on it.
 *
 * ## The key
 *
 * Both columns hang on the instance's `ENCRYPTION_KEY`. Losing it loses every
 * sealed value, and changing it orphans every lookup hash: it is not rotated
 * without re-sealing, like every other secret the instance holds.
 */

/** `table.column`, as the table is mapped: what a lookup hash is keyed to. */
const COLUMN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** The form of a value that two spellings of it share, unless a caller knows better. */
const defaultNormalise = (value: string): string => value.normalize("NFKC").trim();

/** Seal a value for storage. Sealing the same value twice gives two different strings. */
export function sealColumn(value: string): string {
  return encryptSecret(value);
}

/**
 * Open a sealed column. Null and empty are "no value" and answer null.
 *
 * Anything else that is not an envelope of this instance throws: a plaintext
 * left in a column that is supposed to be sealed is a fault to be found, and
 * returning it as if it had been opened would hide it.
 */
export function openColumn(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined || stored === "") return null;
  if (!isSecretEnvelope(stored)) {
    throw new Error("A sealed column holds a value that was never sealed.");
  }
  return decryptSecret(stored);
}

/**
 * The lookup hash of a value in one column: what is stored beside the sealed
 * value, and what a query for that value compares against.
 *
 * `column` is `table.column`. `normalise` decides which spellings are the same
 * value, and MUST be the same at write and at read; the default folds Unicode
 * forms and trims. Pass one that lower-cases, or strips separators, where the
 * value's own rules say so.
 */
export function columnLookup(
  column: string,
  value: string,
  normalise: (value: string) => string = defaultNormalise,
): string {
  if (!COLUMN.test(column)) {
    throw new Error(
      `A lookup hash is keyed to "table.column" in snake case; "${column}" is not one.`,
    );
  }
  return scopedDigest(`column:${column}`, normalise(value));
}

/** Both at once, for a write: `{ sealed, lookup }`. */
export function sealWithLookup(
  column: string,
  value: string,
  normalise?: (value: string) => string,
): { sealed: string; lookup: string } {
  return { sealed: sealColumn(value), lookup: columnLookup(column, value, normalise) };
}
