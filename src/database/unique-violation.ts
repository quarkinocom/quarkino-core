/**
 * @file src/database/unique-violation.ts
 * @description The one answer to "did this write lose at a unique index?".
 *
 * ## Why this file exists
 *
 * Before it, `isUniqueViolation` was declared **twenty-six times, in twenty-six
 * files, with five different bodies** — twenty-one duck-typed on `code`, two
 * using `instanceof`, one typing `code` as `string` rather than `unknown`, one
 * column-aware, and one that inspects the driver adapter's constraint metadata.
 * Twenty-six copies is not duplication; it is an abstraction that was never
 * written, and every new author re-derived it from whichever neighbour they
 * happened to read.
 *
 * The cost was measured: three of the four admin writes in #842 have **no
 * catch at all**, so a caller that loses a race gets a raw Prisma error as a
 * **500** where the contract documents 409 or 404. The fourth —
 * `createCouponForAdmin` — does catch, and is the positive control. Nobody
 * decided the other three should differ. There was simply nothing to import.
 *
 * ## Why the predicate takes two shapes
 *
 * Which shape arrives is the **driver's** choice and not part of a contract we
 * control. The engine-side shape reports `meta.target` — either the index name
 * or its columns, as a string or an array. The driver adapter reports the index
 * by name inside `meta.driverAdapterError.cause`, with the columns under
 * `constraint.fields`. Reading only the shape observed today is how a handler
 * silently starts answering 500 after a client upgrade, so every reader here
 * checks all of them and normalises to one list.
 *
 * `isUniqueViolation` is deliberately the widest of the five old bodies: every
 * one of them was a *subset* of this, so no caller loses behaviour by adopting
 * it. The narrowing ones — "was it THIS index?" — are `isUniqueViolationOn`,
 * which is a different question and now has a different name.
 */

import { Prisma } from "../generated/prisma/client.js";

/** Prisma's code for "unique constraint failed". */
const UNIQUE_VIOLATION = "P2002";

interface DriverAdapterCause {
  originalMessage?: string;
  constraint?: { fields?: string[]; index?: string };
}

interface KnownRequestErrorShape {
  code?: unknown;
  meta?: {
    target?: unknown;
    driverAdapterError?: { cause?: DriverAdapterCause };
  };
}

/**
 * Did this error come from a unique index?
 *
 * Accepts both a real `PrismaClientKnownRequestError` and anything carrying
 * `code: "P2002"`, because both shapes reach callers: the engine throws the
 * class, and a few paths (batch payloads, re-thrown wrappers) hand on a plain
 * object. Twenty-one of the twenty-six old copies only checked the duck-typed
 * shape and two only checked `instanceof`; accepting both is the union, so
 * adopting this widens nobody's catch into something it used to refuse.
 */
export function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === UNIQUE_VIOLATION;
  }
  if (typeof error !== "object" || error === null) return false;
  return (error as KnownRequestErrorShape).code === UNIQUE_VIOLATION;
}

/**
 * Every name the driver gave for the index that refused the write — column
 * names, the index's own name, or both, depending on which shape arrived.
 *
 * Empty when the error is not a unique violation, and **also** when it is one
 * the driver described in none of the three places. An empty list therefore
 * means "we do not know which index", never "no index" — which is why
 * `isUniqueViolationOn` answers `false` on it rather than `true`.
 */
export function uniqueViolationNames(error: unknown): string[] {
  if (!isUniqueViolation(error)) return [];
  const meta = (error as KnownRequestErrorShape).meta;
  const names: string[] = [];

  const target = meta?.target;
  if (Array.isArray(target))
    names.push(...target.filter((t): t is string => typeof t === "string"));
  else if (typeof target === "string") names.push(target);

  const constraint = meta?.driverAdapterError?.cause?.constraint;
  if (constraint?.index) names.push(constraint.index);
  if (Array.isArray(constraint?.fields)) names.push(...constraint.fields);

  return names;
}

/**
 * Did this write lose at an index that the caller can NAME?
 *
 * `needle` is a column name or an index name. A column is matched exactly
 * against the reported names; an index name is matched as a substring of them
 * and of the driver's `originalMessage`, because the engine reports
 * `users_email_key` where the adapter reports the message that contains it.
 *
 * ⚠️ Use this — not `isUniqueViolation` — wherever the handler turns the error
 * into a **specific** message. A table with two unique indexes and a bare
 * `isUniqueViolation` tells the user their email is taken when their phone
 * number was.
 */
export function isUniqueViolationOn(error: unknown, needle: string): boolean {
  const names = uniqueViolationNames(error);
  if (names.some((name) => name === needle || name.includes(needle))) return true;

  const message = (error as KnownRequestErrorShape | null)?.meta?.driverAdapterError?.cause
    ?.originalMessage;
  return typeof message === "string" && message.includes(needle);
}

/**
 * Did this write lose at an index spanning ALL of these columns?
 *
 * The last-resort form, for a composite index the driver named in neither
 * `meta.target` nor `constraint.index`: the column set identifies it as long as
 * no other constraint on the table spans exactly the same columns, which the
 * caller is the one in a position to know.
 */
export function isUniqueViolationOnAll(error: unknown, columns: readonly string[]): boolean {
  if (columns.length === 0) return false;
  const names = uniqueViolationNames(error);
  return columns.every((column) => names.includes(column));
}
