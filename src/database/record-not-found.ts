/**
 * @file src/database/record-not-found.ts
 * @description The one answer to "did this write find no row?".
 *
 * ## Why this is a separate file from `unique-violation.ts`
 *
 * Because it is a different question, and the sibling module's whole point is
 * that a predicate answering a *specific* question must not wear a *generic*
 * name (see `isUniqueViolationOn` there). `P2002` is "somebody else has this
 * value"; `P2025` is "there is nothing here to write". A handler turns them
 * into 409 and 404, which are not interchangeable answers.
 *
 * ## What it is for, and what it is NOT for
 *
 * 🔴 **Prefer `deleteIfPresent`.** A delete whose "already gone" is a
 * *count* rather than an *exception* has no error to classify at all — that is
 * idiom **A** of `docs/concurrency-contract.md`, and it is the repair #842
 * actually wants. This predicate is for the cases where the write must return
 * the ROW it changed, so `updateMany` cannot carry it: an admin update that
 * returns a DTO, or one whose caller diffs `before` against `after` for the
 * audit trail. There the read is load-bearing and only the write's own refusal
 * needs a name.
 *
 * Before this file, `"P2025"` appeared in `src/` exactly **zero** times while
 * six scenarios in four test files pinned it escaping to the client as a 500.
 * The tests had recorded the defect; there was simply nothing to import.
 */

import { Prisma } from "../generated/prisma/client.js";

/** Prisma's code for "an operation failed because it depends on one or more records that were required but not found". */
const RECORD_NOT_FOUND = "P2025";

/**
 * Did this write fail because the row was not there?
 *
 * Accepts both the thrown class and anything carrying `code: "P2025"`, for the
 * reason `isUniqueViolation` does: the engine throws the class, and batch
 * payloads and re-thrown wrappers hand on a plain object. Accepting both is the
 * union, so no caller's catch is narrowed by adopting it.
 */
export function isRecordNotFound(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === RECORD_NOT_FOUND;
  }
  if (typeof error !== "object" || error === null) return false;
  return (error as { code?: unknown }).code === RECORD_NOT_FOUND;
}
