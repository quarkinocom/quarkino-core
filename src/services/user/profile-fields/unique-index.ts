import { prisma } from "../../../database/prisma.js";
import { uniqueViolationNames } from "../../../database/unique-violation.js";

/**
 * The database half of a `unique` profile field (M35 T34.5a).
 *
 * A service-level "is this taken?" check races two concurrent registrations and
 * loses — both read "free", both write, and the instance now has two people
 * holding one national ID number. For a field somebody declared unique that is
 * the single outcome the flag exists to prevent, so the constraint lives in
 * Postgres.
 *
 * It cannot be a table constraint, because the values are in one JSONB column
 * shared by every field. It is a **partial unique index on the extracted text**,
 * created when the flag goes on and dropped when it goes off — DDL at runtime,
 * deliberately, because the alternative is a migration per profile field, which
 * is the thing this whole feature exists to avoid.
 *
 * ## Why the key pattern is enforced here and not only at the schema
 *
 * An index name and a JSON path both go into the statement as TEXT — there is no
 * bind parameter for either. `assertIndexableKey` is therefore not a tidiness
 * check: it is the injection boundary, and it runs on every call rather than
 * trusting that whoever stored the row validated it.
 *
 * Soft-deleted accounts are excluded. A tombstone keeps its scrubbed row for
 * order history, and letting it hold a live person's ID number hostage would
 * make erasure the way to lock a value out of an instance forever.
 */

/** The only shape a key may have. Anything else cannot reach a statement. */
const SAFE_KEY = /^[a-z][a-z0-9_]{0,50}$/;

export function isIndexableKey(key: string): boolean {
  return SAFE_KEY.test(key);
}

export function assertIndexableKey(key: string): void {
  if (!isIndexableKey(key)) {
    // Not a user-facing message: a key that fails this never came from the
    // admin API, whose schema pins the same pattern.
    throw new Error(
      `Profile field key "${key}" is not safe to name an index. Keys are lower-snake, ` +
        `start with a letter and are at most 51 characters — enforced here because the ` +
        `key reaches the statement as text, not as a bind parameter.`,
    );
  }
}

/** The index a unique field owns. Derived from the key, so it is findable. */
export function uniqueIndexName(key: string): string {
  assertIndexableKey(key);
  return `users_profile_${key}_unique_idx`;
}

/**
 * Make the value of `key` unique across live accounts.
 *
 * `IF NOT EXISTS` so turning the flag on twice is not an error. NOT
 * `CONCURRENTLY`: an admin declaring a profile field unique is a rare deliberate
 * act on a table this product keeps small, and `CONCURRENTLY` cannot run inside
 * the transaction the caller may already be in.
 *
 * If two accounts already answer it the same way, Postgres refuses to build the
 * index and this throws. That is the correct answer — the flag is a promise
 * about existing data as much as future data — and the caller turns it into a
 * keyed refusal naming the collision.
 */
export async function createUniqueProfileIndex(key: string): Promise<void> {
  const name = uniqueIndexName(key);
  await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS "${name}" ON "users" (("metadata" ->> '${key}')) ` +
      `WHERE "deleted_at" IS NULL AND "metadata" ->> '${key}' IS NOT NULL`,
  );
}

export async function dropUniqueProfileIndex(key: string): Promise<void> {
  const name = uniqueIndexName(key);
  await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "${name}"`);
}

/** Whether the index is actually there — what the tests assert against. */
export async function uniqueProfileIndexExists(key: string): Promise<boolean> {
  const name = uniqueIndexName(key);
  const rows = await prisma.$queryRaw<{ indexname: string }[]>`
    SELECT indexname FROM pg_indexes WHERE tablename = 'users' AND indexname = ${name}
  `;
  return rows.length > 0;
}

/**
 * The key of the profile field whose unique index refused a write, or null when
 * the violation was some other index (F-281, F-287). Reads the index's own name,
 * which `uniqueIndexName` derives from the key, so a field called `phone` or
 * `email` is not mistaken for the account's own columns.
 */
export function profileKeyOfUniqueViolation(error: unknown): string | null {
  const message = (
    error as {
      meta?: { driverAdapterError?: { cause?: { originalMessage?: unknown } } };
    } | null
  )?.meta?.driverAdapterError?.cause?.originalMessage;
  const candidates = [
    ...uniqueViolationNames(error),
    ...(typeof message === "string" ? [message] : []),
  ];
  for (const candidate of candidates) {
    const match = /users_profile_([a-z][a-z0-9_]{0,50})_unique_idx/.exec(candidate);
    if (match) return match[1]!;
  }
  return null;
}

/**
 * Did building the index fail because answers already collide (F-586)?
 *
 * A raw statement does not come back as `P2002`: the driver reports it as a
 * failed raw query (`P2010`) whose cause is the engine's unique violation
 * (SQLSTATE 23505). Anything else — a lost connection, a lock timeout — is not
 * a collision and must not be told as one.
 */
export function isDuplicateKeyBuildingIndex(error: unknown): boolean {
  const cause = (
    error as {
      meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } } };
    } | null
  )?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "23505" || cause?.kind === "UniqueConstraintViolation";
}
