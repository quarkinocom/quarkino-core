import { createHash } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import type { ReferenceFields, ReferenceTx } from "./define.js";

/**
 * What the reference-data sync last wrote, per row (M71 T71.2, D71.2).
 *
 * A row's `default` fields are the operator's once written. The sync may move
 * them to a newer default only while the row is untouched since it last wrote
 * them, and "untouched" is decided by comparing the row today with a hash of
 * what the sync wrote. The hash replaces the audit column Quark had to add to
 * every table (`updated_by` zero).
 *
 * 🔒 The ledger holds keys and hashes, never a value (AC10). A default setting
 * may hold a secret, and a second table holding it would be a second place to
 * leak it from.
 */

/**
 * One value as a stable string: object keys sorted, a `Decimal` as its
 * string, a date as ISO 8601, a `bigint` as digits, `undefined` as `null`.
 * Two reads of the same values produce the same string in any process, which
 * is what a hash compared across releases needs: a serialisation that drifted
 * would read every row as customised.
 *
 * A definition declares a `Decimal` field as its string (`"453.59237"`), and
 * its store reads it back the same way.
 */
export function canonical(value: unknown): string {
  return JSON.stringify(normalise(value));
}

function normalise(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (Prisma.Decimal.isDecimal(value)) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(normalise);
  if (typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, normalise(object[key])]),
    );
  }
  return value;
}

/** The named fields of a row, as one hash. */
export function fieldsHash(fields: ReferenceFields, names: readonly string[]): string {
  const picked = Object.fromEntries(names.map((name) => [name, fields[name]]));
  return createHash("sha256").update(canonical(picked)).digest("hex");
}

export interface LedgerEntry {
  rowKey: string;
  /**
   * The hash of the `default` fields as the sync last wrote them. `null` when
   * the sync has never written them: the row was there before the ledger,
   * with values other than the defaults, and nobody can tell an operator's
   * edit from an older default. Such a row is left alone for good.
   */
  hash: string | null;
}

export async function readLedger(
  tx: ReferenceTx,
  definition: string,
): Promise<Map<string, LedgerEntry>> {
  const rows = await tx.referenceDataLedger.findMany({
    where: { definition },
    select: { rowKey: true, hash: true },
  });
  return new Map(rows.map((row) => [row.rowKey, row]));
}

/**
 * One row's entries under any of `definitions`, by definition. For a writer
 * that decides a row at a time (the divisions import) rather than a whole
 * definition at once, so it reads one row and not every row of a definition.
 */
export async function readLedgerRow(
  tx: ReferenceTx,
  definitions: readonly string[],
  rowKey: string,
): Promise<Map<string, LedgerEntry>> {
  const rows = await tx.referenceDataLedger.findMany({
    where: { definition: { in: [...definitions] }, rowKey },
    select: { definition: true, rowKey: true, hash: true },
  });
  return new Map(rows.map((row) => [row.definition, { rowKey: row.rowKey, hash: row.hash }]));
}

export interface LedgerRecord {
  definition: string;
  owner: string;
  rowKey: string;
  hash: string | null;
  version: string;
}

export async function recordLedger(
  tx: ReferenceTx,
  entry: LedgerRecord,
  existing: boolean,
): Promise<void> {
  const data = { hash: entry.hash, owner: entry.owner, appliedVersion: entry.version };
  if (existing) {
    await tx.referenceDataLedger.update({
      where: { definition_rowKey: { definition: entry.definition, rowKey: entry.rowKey } },
      data: { ...data, appliedAt: new Date() },
    });
  } else {
    await tx.referenceDataLedger.create({
      data: { ...data, definition: entry.definition, rowKey: entry.rowKey },
    });
  }
}

/**
 * Record the rows a sync has just created, in one statement (T71.11). A fresh
 * install creates thousands, the division tree most of them, and a statement
 * each was a round trip each.
 */
export async function recordCreated(
  tx: ReferenceTx,
  entries: readonly LedgerRecord[],
): Promise<void> {
  if (entries.length === 0) return;
  await tx.referenceDataLedger.createMany({
    data: entries.map((entry) => ({
      definition: entry.definition,
      owner: entry.owner,
      rowKey: entry.rowKey,
      hash: entry.hash,
      appliedVersion: entry.version,
    })),
  });
}
