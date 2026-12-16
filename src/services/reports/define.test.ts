import { describe, expect, it } from "vitest";
import { Prisma } from "../../generated/prisma/client.js";
import { defineReport } from "./define.js";
import { buildRegistryForTests } from "./registry.js";
import type { ReportDefinition } from "./types.js";

/**
 * The boot-time guards (M43 T43.1a AC1, AC5; T43.1e AC2).
 *
 * Every case here is a mistake a developer will make, and every one of them
 * must stop the process starting rather than reach an operator. The widget
 * registry's tests are the template — same shape, same reasoning.
 *
 * Each guard was verified against the BROKEN code before it was trusted: the
 * check was commented out in turn and the matching case failed with a message
 * naming the definition and the problem, not a downstream `undefined`.
 */

function base(overrides: Partial<ReportDefinition> = {}): ReportDefinition {
  return {
    key: "commerce.example",
    label: "Example",
    category: "commerce",
    permission: "orders.report",
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    defaultRangeDays: 30,
    granularities: ["month"],
    cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
    scope: { kind: "scoped", permission: "orders.report", ownerNote: "no operator-owner column" },
    columns: [{ key: "period", label: "Period", type: "text" }],
    run: () => Promise.resolve({ rows: [] }),
    ...overrides,
  } as ReportDefinition;
}

describe("defineReport — the boot-time guards", () => {
  it("accepts a well-formed definition and freezes it", () => {
    const def = defineReport(base());
    expect(Object.isFrozen(def)).toBe(true);
  });

  it("refuses a key that is not dotted snake_case", () => {
    expect(() => defineReport(base({ key: "BestSellers" }))).toThrow(/dotted snake_case/);
    expect(() => defineReport(base({ key: "commerce" }))).toThrow(/dotted snake_case/);
  });

  it("refuses a permission the catalog does not declare", () => {
    // `orders.invent` is not one of the fifteen verbs, so no role could ever
    // hold it — the report would be unreachable rather than merely forbidden.
    expect(() => defineReport(base({ permission: "orders.invent" }))).toThrow(/not in the catalog/);
  });

  it("refuses a free-form filter schema", () => {
    expect(() => defineReport(base({ filterSchema: { type: "object", properties: {} } }))).toThrow(
      /additionalProperties: false/,
    );
  });

  it("refuses a missing or nonsensical cache policy", () => {
    expect(() =>
      defineReport(base({ cachePolicy: undefined as unknown as ReportDefinition["cachePolicy"] })),
    ).toThrow(/must declare a cachePolicy/);
    expect(() =>
      defineReport(base({ cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 0 } })),
    ).toThrow(/openPeriodTtlSeconds/);
    expect(() =>
      defineReport(
        base({
          cachePolicy: {
            dataset: "guesswork" as ReportDefinition["cachePolicy"]["dataset"],
            openPeriodTtlSeconds: 60,
          },
        }),
      ),
    ).toThrow(/unknown cache dataset/);
  });

  it("refuses a definition that says neither scoped nor why it cannot be (T43.1e AC2)", () => {
    expect(() =>
      defineReport(base({ scope: { kind: "scoped", permission: "orders.report" } })),
    ).toThrow(/either scope.owner .* or scope.ownerNote/s);
    expect(() =>
      defineReport(
        base({
          scope: {
            kind: "scoped",
            permission: "orders.report",
            owner: { field: "authorId", column: Prisma.raw('"author_id"') },
            ownerNote: "and also this",
          },
        }),
      ),
    ).toThrow(/and not both/);
    expect(() => defineReport(base({ scope: { kind: "unscoped", reason: "  " } }))).toThrow(
      /must say why/,
    );
  });

  it("refuses a money column with no currency column beside it", () => {
    expect(() =>
      defineReport(base({ columns: [{ key: "netMinor", label: "Net", type: "money" }] })),
    ).toThrow(/must name its currencyKey/);
    expect(() =>
      defineReport(
        base({
          columns: [{ key: "netMinor", label: "Net", type: "money", currencyKey: "ccy" }],
        }),
      ),
    ).toThrow(/not one of its columns/);
  });

  it("refuses personal columns with no permission to unlock them, and the reverse", () => {
    expect(() =>
      defineReport(
        base({ columns: [{ key: "email", label: "Email", type: "text", personal: true }] }),
      ),
    ).toThrow(/personalColumnPermission/);
    expect(() => defineReport(base({ personalColumnPermission: "users.export" }))).toThrow(
      /no personal columns/,
    );
  });

  it("refuses a duplicated column or series key", () => {
    expect(() =>
      defineReport(
        base({
          columns: [
            { key: "period", label: "Period", type: "text" },
            { key: "period", label: "Again", type: "text" },
          ],
        }),
      ),
    ).toThrow(/declares the column "period" twice/);
    expect(() =>
      defineReport(
        base({
          series: [
            { key: "net", label: "Net", axis: "time", unit: "money" },
            { key: "net", label: "Net again", axis: "time", unit: "money" },
          ],
        }),
      ),
    ).toThrow(/declares the series "net" twice/);
  });
});

describe("the registry", () => {
  it("refuses two reports sharing a key (AC5)", () => {
    const a = defineReport(base());
    const b = defineReport(base({ label: "The same key" }));
    expect(() => buildRegistryForTests([a, b])).toThrow(/Duplicate report key/);
  });

  it("keys every definition it is given", () => {
    const registry = buildRegistryForTests([
      defineReport(base()),
      defineReport(base({ key: "commerce.other" })),
    ]);
    expect([...registry.keys()]).toEqual(["commerce.example", "commerce.other"]);
  });
});
