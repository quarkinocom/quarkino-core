import { describe, expect, it } from "vitest";
import { ALWAYS_FULL, fullSuiteReasons, selectImpacted } from "../../scripts/test-impacted.js";

/**
 * The impacted-test selector is ordinary code and is tested like any other (#22).
 *
 * It deserves more suspicion than most, because its failure mode is silent: a
 * selector that under-selects reports a green run over tests it never executed,
 * and the reader has no way to tell that from a real pass. So the cases below
 * are mostly about the OVER-selection rules — the ones that make it give up.
 */

/**
 * A small repository with the two shapes that matter.
 *
 * `orders.test.ts` boots the app, so it reaches every service through the
 * composition root — the shape 106 real test files have. `report.test.ts`
 * imports one module directly and never boots anything, which is the shape a
 * unit test has and the only shape this tool can narrow on.
 */
const IMPORTS = new Map<string, string[]>([
  ["test/integration/orders.test.ts", ["src/app.ts"]],
  ["test/unit/report.test.ts", ["src/services/reporting/build.ts"]],
  ["src/app.ts", ["src/services/orders/place.ts", "src/services/content/entries.ts"]],
  ["src/services/orders/place.ts", ["src/services/orders/total.ts", "src/utils/money.ts"]],
  ["src/services/orders/total.ts", []],
  ["src/services/content/entries.ts", []],
  ["src/services/reporting/build.ts", []],
  ["src/utils/money.ts", []],
]);
const TESTS = ["test/integration/orders.test.ts", "test/unit/report.test.ts"];

function select(changed: string[], graphStale = false) {
  return selectImpacted({ changed, imports: IMPORTS, testFiles: TESTS, graphStale });
}

describe("selecting the tests a diff can affect (#22)", () => {
  it("runs the tests that reach the changed service, and only those (AC1)", () => {
    const selection = select(["src/services/reporting/build.ts"]);
    expect(selection.mode).toBe("impacted");
    expect(selection.files).toEqual(["test/unit/report.test.ts"]);
  });

  it("follows the import graph transitively rather than one hop", () => {
    // `orders.test.ts` reaches `total.ts` through `app.ts` and then `place.ts`.
    // A one-hop selector would miss it and report green over a test it never
    // ran, which is the exact failure this tool must not have.
    expect(select(["src/services/orders/total.ts"]).files).toEqual([
      "test/integration/orders.test.ts",
    ]);
  });

  it("selects a changed test file even when nothing imports it", () => {
    expect(select(["test/unit/report.test.ts"]).files).toEqual(["test/unit/report.test.ts"]);
  });

  it("🔒 falls back to the full suite for a shared utility (AC2)", () => {
    // `src/utils/money.ts` IS reachable from one test in this fixture, so a
    // graph-only selector would happily select just that one. It must not: a
    // utility is imported by places the graph in front of it does not describe,
    // and over-selecting is free while under-selecting is a false green.
    const selection = select(["src/utils/money.ts"]);
    expect(selection.mode).toBe("full");
    expect(selection.files).toEqual([]);
    expect(selection.reasons.join(" ")).toMatch(/shared utility/);
  });

  it("🔒 falls back for a test helper (AC3)", () => {
    const selection = select(["test/helpers/db.ts"]);
    expect(selection.mode).toBe("full");
    expect(selection.reasons.join(" ")).toMatch(/imported by hundreds/);
  });

  it("🔒 falls back for the schema and for a migration, always (AC5)", () => {
    // Any file of the folder (M73 T73.2), and the config that names it.
    expect(select(["prisma/schema/commerce/orders.prisma"]).mode).toBe("full");
    expect(select(["prisma/schema/schema.prisma"]).mode).toBe("full");
    expect(select(["prisma.config.ts"]).mode).toBe("full");
    const migration = select(["prisma/migrations/20260101_add_thing/migration.sql"]);
    expect(migration.mode).toBe("full");
    // A migration changes the DATABASE. No import edge records that, so no
    // amount of graph walking could have found it.
    expect(migration.reasons.join(" ")).toMatch(/changes the database, not the code/);
  });

  it("🔒 falls back when the endpoint graph is stale, instead of selecting from it (AC7)", () => {
    const selection = select(["src/services/orders/place.ts"], true);
    expect(selection.mode).toBe("full");
    expect(selection.reasons.join(" ")).toMatch(/gen:inventory/);
  });

  it("🔒 says what it skipped and why, on every run (AC4)", () => {
    const selection = select(["src/services/reporting/build.ts"]);
    const said = selection.reasons.join(" ");
    // The count of what was NOT run, and the reason it is safe to skip it —
    // a selection tool silent about its own scope is how a false green becomes
    // trusted.
    expect(said).toMatch(/1 of 2 test files/);
    expect(said).toMatch(/NOT being run/);
    expect(said).toMatch(/CI runs the whole suite/);
  });

  it("🔒 does not narrow on an empty diff", () => {
    // "Nothing changed" is not "nothing to test" — it usually means the caller
    // passed the wrong base, and a tool that answers a broken question with an
    // empty run has answered it wrongly.
    expect(select([]).mode).toBe("full");
  });

  it("reports every reason, not the first one", () => {
    const reasons = fullSuiteReasons([
      "prisma/schema/kernel/identity.prisma",
      "src/utils/money.ts",
    ]);
    expect(reasons).toHaveLength(2);
  });

  it("🔒 selects a test whose ONLY route into the source tree is the composition root", () => {
    // The regression that killed the first version of this selector. An endpoint
    // test's single edge into `src/` is `await import("../../../src/app.js")`;
    // it never names the service it exercises. 106 test files in this repository
    // are shaped that way. An earlier draft stopped the walk at `src/app.ts` —
    // which narrows beautifully and skips every one of them for any service
    // change, including the endpoint tier, where a service change most needs
    // checking.
    //
    const viaRoot = selectImpacted({
      changed: ["src/services/content/entries.ts"],
      imports: new Map([
        ["test/endpoint/thing.test.ts", ["src/app.ts"]],
        ["src/app.ts", ["src/services/content/entries.ts"]],
        ["src/services/content/entries.ts", []],
      ]),
      testFiles: ["test/endpoint/thing.test.ts"],
      graphStale: false,
    });
    expect(
      viaRoot.files,
      "a test that reaches the changed service only through the composition root was not " +
        "selected. That is the false-green shape this tool must not have.",
    ).toEqual(["test/endpoint/thing.test.ts"]);
  });

  it("🔒 still falls back to the full suite when the composition root itself changes", () => {
    expect(ALWAYS_FULL.some((rule) => rule.match.test("src/app.ts"))).toBe(true);
    expect(select(["src/app.ts"]).mode).toBe("full");
  });
});
