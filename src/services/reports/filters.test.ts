import { describe, expect, it } from "vitest";
import { AppError } from "../../utils/app-error.js";
import { coerceQueryFilters, validateFilters } from "./filters.js";
import { defineReport } from "./define.js";
import type { ReportDefinition } from "./types.js";

/**
 * Declared filters, validated per request (M43 T43.1a AC3).
 *
 * The property under test is that an undeclared filter is REFUSED. Silently
 * dropping it is how a report answers a question nobody asked: the operator
 * narrows by brand, the word is discarded, and the shop-wide total comes back
 * looking exactly like a brand's.
 *
 * Verified against the broken code: replacing the `if (!prop) throw` with a
 * `continue` made "refuses a filter the report does not declare" fail with the
 * unknown filter merged into the result — the precise shape of the bug.
 */
const report: ReportDefinition = defineReport({
  key: "commerce.filters_example",
  label: "Example",
  category: "commerce",
  permission: "orders.report",
  filterSchema: {
    type: "object",
    additionalProperties: false,
    required: ["measure"],
    properties: {
      measure: { type: "string", enum: ["revenue", "units"], default: "revenue" },
      limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      includeDrafts: { type: "boolean", default: false },
    },
  },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: { kind: "scoped", permission: "orders.report", ownerNote: "no operator-owner column" },
  columns: [{ key: "period", label: "Period", type: "text" }],
  run: () => Promise.resolve({ rows: [] }),
});

describe("validateFilters", () => {
  it("merges the declared defaults", () => {
    expect(validateFilters(report, {})).toEqual({
      measure: "revenue",
      limit: 10,
      includeDrafts: false,
    });
  });

  /**
   * A refusal is asserted by its KEY and its params, not by its English text:
   * the message is resolved from the i18n catalog by the error handler, so a
   * unit test that read `err.message` would be asserting the fallback rather
   * than what an operator is actually told.
   */
  function refusal(run: () => unknown): AppError {
    try {
      run();
    } catch (err) {
      if (err instanceof AppError) return err;
      throw err;
    }
    throw new Error("expected the filter to be refused");
  }

  it("refuses a filter the report does not declare, naming it", () => {
    const err = refusal(() => validateFilters(report, { brand: "brand-x" }));
    expect(err.statusCode).toBe(400);
    expect(err.messageKey).toBe("report.unknown_filter");
    expect(err.messageParams).toMatchObject({ filter: "brand", report: report.label });
    expect(err.details).toEqual({ filter: "brand", report: report.key });
  });

  it("refuses a declared filter with the wrong type or an out-of-range value", () => {
    const notANumber = refusal(() => validateFilters(report, { limit: "ten" }));
    expect(notANumber.messageParams).toMatchObject({ filter: "limit" });
    expect(notANumber.details).toEqual({ report: report.key, filter: "limit" });
    expect(notANumber.messageTerms).toMatchObject({ reason: "validation.value_rule.number" });
    expect(refusal(() => validateFilters(report, { limit: 1000 })).messageTerms).toMatchObject({
      reason: { key: "validation.value_rule.maximum", params: { limit: 100 } },
    });
    // Values that declare no word are named as they are spelled.
    expect(
      refusal(() => validateFilters(report, { measure: "profit" })).messageTerms,
    ).toMatchObject({
      reason: { key: "validation.value_rule.one_of", params: { allowed: "revenue, units" } },
    });
  });

  it("refuses a missing required filter", () => {
    const noDefault = defineReport({
      ...report,
      key: "commerce.filters_required",
      filterSchema: {
        type: "object",
        additionalProperties: false,
        required: ["brand"],
        properties: { brand: { type: "string" } },
      },
    });
    const err = refusal(() => validateFilters(noDefault, {}));
    expect(err.messageKey).toBe("report.filter_required");
    expect(err.messageParams).toMatchObject({ filter: "brand" });
  });

  it("ignores an explicitly absent value rather than refusing it", () => {
    // `?limit=` on a querystring, or a client sending `null`, means "not set" —
    // which is different from a value that fails validation.
    expect(validateFilters(report, { limit: undefined, includeDrafts: null })).toEqual({
      measure: "revenue",
      limit: 10,
      includeDrafts: false,
    });
  });
});

describe("coerceQueryFilters", () => {
  it("reads a querystring's strings as the declared types", () => {
    expect(coerceQueryFilters(report, { limit: "25", includeDrafts: "true" })).toEqual({
      limit: 25,
      includeDrafts: true,
    });
  });

  it("leaves an unparseable value alone so the validator names it", () => {
    // Coercing "ten" to NaN would produce "must be a number" for a value that
    // is a number-shaped mistake; leaving it a string produces the same
    // message with the word the operator actually typed still in play.
    expect(coerceQueryFilters(report, { limit: "ten" })).toEqual({ limit: "ten" });
  });

  it("passes an undeclared key through untouched, so it is refused by name", () => {
    expect(coerceQueryFilters(report, { brand: "brand-x" })).toEqual({ brand: "brand-x" });
  });
});
