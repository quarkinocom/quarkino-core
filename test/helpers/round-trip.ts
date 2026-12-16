import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { prisma } from "./db.js";

/**
 * Round-trip verification (M30 T30.6).
 *
 * The milestone's first golden rule is that **a 2xx is not proof**. A handler
 * can answer 201 and write nothing, write the wrong column, or drop a nested
 * JSON field silently — and a status-code assertion will pass through all
 * three. Every write scenario therefore has to read the row back.
 *
 * These helpers exist so that reading it back is one line instead of six, and
 * so the failure is diagnosable without re-running: the message names the
 * model, the `where` that located (or failed to locate) the row, and the exact
 * fields that differ with both values. A round-trip failure should tell you
 * what the handler did wrong, not merely that it did something wrong.
 */

/** The Prisma delegates these helpers can address, keyed by model name. */
type ModelName = keyof typeof prisma & string;

interface Delegate {
  findFirst: (args: unknown) => Promise<Record<string, unknown> | null>;
  count: (args: unknown) => Promise<number>;
}

function delegate(model: ModelName): Delegate {
  const client = prisma as unknown as Record<string, Delegate | undefined>;
  const found = client[model];
  if (!found || typeof found.findFirst !== "function") {
    throw new Error(
      `"${model}" is not a Prisma model — expected one of the client's delegates ` +
        `(e.g. "user", "order", "contentEntry"), camel-cased as Prisma exposes them`,
    );
  }
  return found;
}

function show(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

/** `JSON.stringify` with object keys sorted at every depth, so order cannot decide equality. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, raw: unknown) => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const record = raw as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((k) => [k, record[k]]),
    );
  });
}

/** Dates and Decimals compare by value, not identity; everything else deep-equals. */
function matches(actual: unknown, expected: unknown): boolean {
  if (expected instanceof Date && actual instanceof Date) {
    return actual.getTime() === expected.getTime();
  }
  if (
    actual !== null &&
    typeof actual === "object" &&
    "toString" in actual &&
    (typeof expected === "number" || typeof expected === "string")
  ) {
    // Prisma Decimal and BigInt both stringify to their exact value.
    if (String(actual) === String(expected)) return true;
  }
  if (typeof actual === "object" || typeof expected === "object") {
    // 🔴 Key-ORDER-insensitive, since #933. This was a plain
    // `JSON.stringify(a) === JSON.stringify(b)`, which makes two identical
    // documents unequal when their keys are in a different order — and
    // Postgres `jsonb` NORMALISES key order on write (by key length, then
    // bytewise). So every assertion here about a stored JSON column was
    // comparing against whatever order the test author happened to type, and
    // passed only by luck. A saved search storing `{field, op, value}` came
    // back as `{op, field, value}` and the round-trip scenario failed for a
    // reason that had nothing to do with saved searches.
    //
    // No assertion becomes weaker: key order carries no meaning in `jsonb`,
    // and nothing can be asserting it deliberately when the database does not
    // preserve it.
    return stableJson(actual) === stableJson(expected);
  }
  return actual === expected;
}

/**
 * Assert that a row exists and carries the expected values.
 *
 * `match` is a partial: only the named fields are compared, so a test states
 * what the endpoint promised rather than restating the whole row. Nested JSON
 * columns compare structurally, which is where silent drops usually hide.
 *
 * Returns the row, so a test can chain further assertions on it.
 */
export async function expectPersisted<T extends Record<string, unknown>>(
  model: ModelName,
  where: Record<string, unknown>,
  match: Record<string, unknown> = {},
): Promise<T> {
  const row = await delegate(model).findFirst({ where });
  if (!row) {
    const near = await delegate(model).count({});
    throw new Error(
      `expectPersisted: no ${model} matched ${JSON.stringify(where)}\n` +
        `  the write did not land, or landed under different values ` +
        `(${near} ${model} row(s) exist in total)`,
    );
  }

  const differences = Object.entries(match)
    .filter(([field, expected]) => !matches(row[field], expected))
    .map(
      ([field, expected]) => `    ${field}: expected ${show(expected)}, got ${show(row[field])}`,
    );

  if (differences.length > 0) {
    throw new Error(
      `expectPersisted: ${model} matched ${JSON.stringify(where)} but ` +
        `${differences.length} field(s) differ:\n${differences.join("\n")}`,
    );
  }
  return row as T;
}

/** Assert the row is gone for good — a hard delete really removed it. */
export async function expectGone(model: ModelName, where: Record<string, unknown>): Promise<void> {
  const row = await delegate(model).findFirst({ where });
  if (row) {
    throw new Error(
      `expectGone: ${model} matching ${JSON.stringify(where)} still exists — ` +
        `the delete was accepted but the row survived` +
        (row.deletedAt ? ` (it is soft-deleted; use expectSoftDeleted instead)` : ""),
    );
  }
}

/**
 * Assert the row survives but is tombstoned. Deliberately distinct from
 * {@link expectGone}: confusing the two is how a "delete" endpoint ends up
 * asserted against the wrong retention behaviour.
 */
export async function expectSoftDeleted(
  model: ModelName,
  where: Record<string, unknown>,
): Promise<void> {
  const row = await delegate(model).findFirst({ where });
  if (!row) {
    throw new Error(
      `expectSoftDeleted: no ${model} matched ${JSON.stringify(where)} — ` +
        `the row was hard-deleted, not tombstoned`,
    );
  }
  if (!row.deletedAt) {
    throw new Error(
      `expectSoftDeleted: ${model} matching ${JSON.stringify(where)} has deletedAt = null — ` +
        `it was not tombstoned`,
    );
  }
}

/** Assert exactly how many rows match — the guard against a write that fired twice. */
export async function expectRowCount(
  model: ModelName,
  where: Record<string, unknown>,
  expected: number,
): Promise<void> {
  const actual = await delegate(model).count({ where });
  expect(
    actual,
    `expectRowCount: ${model} matching ${JSON.stringify(where)} — expected ${expected}, found ${actual}`,
  ).toBe(expected);
}

/**
 * Assert an OBJECT was stored — the round-trip for an effect that is not a row
 * (#1037).
 *
 * `POST /media/uploads/local` writes bytes to disk and no row at all; its asset
 * row does not exist until confirm. The four row helpers above cannot express
 * that, so the conventions rule — which recognises this kit — judged a file that
 * DID assert its effect as one that did not. The same holds for any endpoint
 * whose effect is an object in storage.
 *
 * `expected` is the exact bytes, or a length and an optional first byte when
 * the test only knows the shape. The message names the key and the root, since
 * "no such file" alone cannot say which of the two was wrong.
 */
export async function expectObjectStored(
  root: string,
  key: string,
  expected: Buffer | { bytes: number; firstByte?: number },
): Promise<Buffer> {
  let stored: Buffer;
  try {
    stored = await readFile(join(root, key));
  } catch {
    throw new Error(`expectObjectStored: nothing is stored at "${key}" under ${root}`);
  }
  if (Buffer.isBuffer(expected)) {
    expect(stored.equals(expected), `expectObjectStored: "${key}" holds different bytes`).toBe(
      true,
    );
  } else {
    expect(stored.length, `expectObjectStored: "${key}" length`).toBe(expected.bytes);
    if (expected.firstByte !== undefined) {
      expect(stored[0], `expectObjectStored: "${key}" first byte`).toBe(expected.firstByte);
    }
  }
  return stored;
}
