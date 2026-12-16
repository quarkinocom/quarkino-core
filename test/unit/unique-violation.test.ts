import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import {
  isUniqueViolation,
  isUniqueViolationOn,
  isUniqueViolationOnAll,
  uniqueViolationNames,
} from "../../src/database/unique-violation.js";

/**
 * The one unique-violation predicate (W3.1).
 *
 * ## What this replaced
 *
 * **Fifty-seven sites** asked "did this write lose at a unique index?" in their
 * own words: twenty-eight named functions in five distinct bodies — and
 * twenty-nine more written inline in a `catch` with no name at all. The named
 * ones were the ones a `grep` for `isUniqueViolation` could find; two of those
 * twenty-eight were called `isUniqueConstraintViolation` instead, which is why
 * the first count said twenty-six. **The name was the one thing that varied**,
 * so the honest predicate for the census is the comparison to the literal
 * `"P2002"`, and that is what the `_meta` rule now bans outside this module.
 *
 * ## Why the shared one has to be the WIDEST body
 *
 * The five bodies were not equivalent. Twenty-one duck-typed on `code`; two
 * used `instanceof`; one typed `code` as `string`; one read `meta.target`; one
 * read `meta.driverAdapterError.cause`. Adopting a *narrower* predicate would
 * have silently turned somebody's 409 into a 500 — so the shared one is the
 * union, and the tests below are one per old body. A caller can only gain.
 *
 * The narrowing question — "was it THIS index?" — is a different function with
 * a different name, because that is the distinction the old code kept losing:
 * `subscription.service.ts` had a body that answered the specific question
 * under the generic name, with a docblock warning about exactly the confusion
 * its own name invited.
 */

/** The engine-side shape: a real `PrismaClientKnownRequestError`. */
function engineError(target?: string | string[]): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
    ...(target === undefined ? {} : { meta: { target } }),
  });
}

/** The adapter-side shape: a plain object carrying the driver's own report. */
function adapterError(cause: Record<string, unknown>): unknown {
  return { code: "P2002", meta: { driverAdapterError: { cause } } };
}

describe("isUniqueViolation — the union of the five bodies it replaced", () => {
  it("accepts the class shape (the two `instanceof` copies)", () => {
    expect(isUniqueViolation(engineError())).toBe(true);
  });

  it("accepts the duck-typed shape (the twenty-one that only checked `code`)", () => {
    expect(isUniqueViolation({ code: "P2002" })).toBe(true);
  });

  it("accepts the duck-typed shape however `code` was typed", () => {
    // One copy declared `code?: string` and twenty declared `code?: unknown`.
    // Both compiled, both ran, and the distinction never existed at runtime —
    // which is the clearest evidence that these were copies and not decisions.
    expect(isUniqueViolation({ code: "P2002", meta: undefined })).toBe(true);
  });

  it("refuses a different Prisma code", () => {
    expect(isUniqueViolation({ code: "P2003" })).toBe(false);
    expect(isUniqueViolation({ code: "P2025" })).toBe(false);
  });

  it("refuses anything that is not an error object", () => {
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation("P2002")).toBe(false);
    expect(isUniqueViolation(new TypeError("boom"))).toBe(false);
  });
});

describe("uniqueViolationNames — every shape the driver might use", () => {
  it("reads `meta.target` as an array", () => {
    expect(uniqueViolationNames(engineError(["email"]))).toEqual(["email"]);
  });

  it("reads `meta.target` as a string", () => {
    expect(uniqueViolationNames(engineError("users_email_key"))).toEqual(["users_email_key"]);
  });

  it("reads the adapter's index name and its columns", () => {
    const error = adapterError({
      constraint: { index: "subs_one_active_idx", fields: ["user_id"] },
    });
    expect(uniqueViolationNames(error)).toEqual(["subs_one_active_idx", "user_id"]);
  });

  it("is empty for a violation the driver described nowhere", () => {
    // 🔴 Empty means "we do not know WHICH index", never "no index". That is
    // why `isUniqueViolationOn` answers false here rather than true: a
    // collision we cannot identify must not be treated as the one we expected.
    expect(uniqueViolationNames(engineError())).toEqual([]);
    expect(isUniqueViolationOn(engineError(), "email")).toBe(false);
  });

  it("is empty for an error that is not a unique violation at all", () => {
    expect(uniqueViolationNames({ code: "P2003", meta: { target: ["email"] } })).toEqual([]);
  });
});

describe("isUniqueViolationOn — the narrowing question", () => {
  it("matches a column exactly", () => {
    expect(isUniqueViolationOn(engineError(["idempotency_key"]), "idempotency_key")).toBe(true);
    expect(isUniqueViolationOn(engineError(["tracking_code"]), "idempotency_key")).toBe(false);
  });

  it("matches an index name inside the engine's own string", () => {
    expect(isUniqueViolationOn(engineError("collection_items_position_key"), "position")).toBe(
      true,
    );
  });

  it("matches the index name inside the adapter's message", () => {
    const error = adapterError({
      originalMessage: 'duplicate key value violates unique constraint "subs_one_active_idx"',
    });
    expect(isUniqueViolationOn(error, "subs_one_active_idx")).toBe(true);
  });

  it("does not match a name from a violation of a different code", () => {
    expect(isUniqueViolationOn({ code: "P2003", meta: { target: ["email"] } }, "email")).toBe(
      false,
    );
  });
});

describe("isUniqueViolationOnAll — the composite index nobody named", () => {
  it("matches when every column is reported", () => {
    const error = adapterError({ constraint: { fields: ["user_id", "plan_category_id"] } });
    expect(isUniqueViolationOnAll(error, ["user_id", "plan_category_id"])).toBe(true);
  });

  it("refuses when only some are", () => {
    const error = adapterError({ constraint: { fields: ["user_id"] } });
    expect(isUniqueViolationOnAll(error, ["user_id", "plan_category_id"])).toBe(false);
  });

  it("refuses an empty column list rather than matching everything", () => {
    // A caller that computed its column list and got nothing must not be told
    // "yes" — an empty `every()` is vacuously true and would make this the
    // widest predicate in the file instead of the narrowest.
    expect(isUniqueViolationOnAll(adapterError({ constraint: { fields: ["a"] } }), [])).toBe(false);
  });
});
