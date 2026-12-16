import { describe, expect, it } from "vitest";
import { parseAndCompileFilter } from "./content-filter.js";

// T3.6 — filter parsing/validation (the SQL-building path is covered e2e).

const allowed = new Set(["category", "year"]);

/** The i18n messageKey of the AppError a thunk throws (M27: the localized text
 * lives in the catalog, so assert the stable key rather than the message). */
function throwKey(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { messageKey?: string }).messageKey;
  }
  throw new Error("expected the call to throw");
}

describe("parseAndCompileFilter", () => {
  it("returns null for an empty/absent filter", () => {
    expect(parseAndCompileFilter(undefined, allowed)).toBeNull();
    expect(parseAndCompileFilter("", allowed)).toBeNull();
  });

  it("rejects invalid JSON", () => {
    expect(throwKey(() => parseAndCompileFilter("{not json", allowed))).toBe(
      "content.filter_expected_object",
    );
  });

  it("rejects an unknown field (whitelist) and unknown operator", () => {
    expect(
      throwKey(() =>
        parseAndCompileFilter(JSON.stringify({ field: "secret", op: "eq", value: "x" }), allowed),
      ),
    ).toBe("content.filter_unknown_field");
    expect(
      throwKey(() =>
        parseAndCompileFilter(
          JSON.stringify({ field: "category", op: "regex", value: "x" }),
          allowed,
        ),
      ),
    ).toBe("content.filter_unknown_operator");
  });

  it("requires an array for `in`", () => {
    expect(
      throwKey(() =>
        parseAndCompileFilter(JSON.stringify({ field: "category", op: "in", value: "x" }), allowed),
      ),
    ).toBe("content.filter_in_requires_array");
  });

  it("bounds nesting depth", () => {
    let node: unknown = { field: "category", op: "eq", value: "x" };
    for (let i = 0; i < 6; i++) node = { and: [node] };
    expect(throwKey(() => parseAndCompileFilter(JSON.stringify(node), allowed))).toBe(
      "content.filter_too_deep",
    );
  });

  it("compiles a valid predicate to a parameterized Sql (value is a bind param)", () => {
    const sql = parseAndCompileFilter(
      JSON.stringify({ field: "category", op: "eq", value: "bags" }),
      allowed,
    );
    expect(sql).not.toBeNull();
    // the value travels as a bind parameter, never concatenated into the text
    expect(sql!.values).toContain("bags");
    expect(sql!.values).toContain("category");
  });
});
