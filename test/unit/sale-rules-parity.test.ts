import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  allSalePanels,
  dependencySatisfied,
} from "../../src/services/commerce/sale-rules/registry.js";
import { conditionMet } from "../../src/services/fields/visibility.js";
import type {
  SaleFieldDefinition,
  SaleValue,
} from "../../src/services/commerce/sale-rules/types.js";

/**
 * The duplicate is retired, and what is NOT retired says why (M58 T58.8,
 * exit criterion 4).
 *
 * M58 promoted four capabilities the sale-rules registry privately carried. A
 * milestone that adds them and leaves the originals has produced a SIXTH place
 * that knows what a field is, which is precisely the condition M35 existed to
 * end — so this file is the check that the promotion actually happened, and
 * that each capability left behind is left behind on purpose.
 *
 * | capability             | outcome                                                      |
 * | ---------------------- | ------------------------------------------------------------ |
 * | conditional visibility | RETIRED — `dependencySatisfied` is an adapter over the shared |
 * |                        | evaluator, asserted below on the same inputs                 |
 * | panel permission       | kept: it decides whether a SECTION exists, beside a feature   |
 * |                        | flag, which the field registry has no concept of              |
 * | panel grouping         | kept: a panel can VANISH with its module; a tab cannot        |
 * | option sources         | kept: a list whose contents are a QUERY, and the registry is  |
 * |                        | pure. IDEA-58.2, and the only one of the four still open      |
 */
const field = (dependsOn?: SaleFieldDefinition["dependsOn"]): SaleFieldDefinition =>
  ({
    key: "dependent",
    labelKey: "x",
    type: "boolean",
    ...(dependsOn ? { dependsOn } : {}),
  }) as SaleFieldDefinition;

/** The inputs the old implementation and the shared one must agree on. */
const CASES: { equals: SaleValue; values: Record<string, SaleValue> }[] = [
  { equals: true, values: { flag: true } },
  { equals: true, values: { flag: false } },
  { equals: true, values: {} },
  { equals: false, values: { flag: false } },
  { equals: "gold", values: { flag: "gold" } },
  { equals: "gold", values: { flag: "silver" } },
  { equals: 3, values: { flag: 3 } },
  { equals: 3, values: { flag: 4 } },
  { equals: ["a", "b"], values: { flag: ["a", "b"] } },
  { equals: ["a", "b"], values: { flag: ["b", "a"] } },
  { equals: ["a"], values: {} },
  { equals: "x", values: { flag: null } },
];

describe("conditional visibility is one mechanism now (T58.8 AC 1)", () => {
  it("🔁 the adapter and the shared evaluator answer identically", () => {
    for (const { equals, values } of CASES) {
      const declared = field({ field: "flag", equals });
      expect(
        dependencySatisfied(declared, values),
        `${JSON.stringify({ equals, values })} disagreed`,
      ).toBe(conditionMet({ field: "flag", equals }, values));
    }
    // A field with no condition is always satisfied — the case every panel
    // without a `dependsOn` takes.
    expect(dependencySatisfied(field(), {})).toBe(true);
    expect(dependencySatisfied(field(), undefined)).toBe(true);
  });

  it("⚠️ the one answer that CHANGED is recorded, and is inert today", () => {
    // An ABSENT controlling key against `equals: null` is now MET, where the
    // old implementation compared `undefined === null` and said no. A key
    // missing from the bag and a key explicitly cleared are the same state to
    // whoever reads them, and the shared evaluator says so.
    expect(dependencySatisfied(field({ field: "flag", equals: null }), {})).toBe(true);

    // Inert, asserted rather than assumed: no panel declares it, so no shipped
    // behaviour moved. This is the assertion that has to be edited — and
    // thought about — the day one does.
    const nullDependent = allSalePanels().flatMap((panel) =>
      panel.fields.filter((f) => f.dependsOn && f.dependsOn.equals === null).map((f) => f.key),
    );
    expect(nullDependent).toEqual([]);
  });

  it("🔴 the adapter really is an adapter — it holds no comparison of its own", () => {
    // The bookkeeping check. A parity test passes just as well against a second
    // copy of the algorithm, which is exactly the state this task exists to
    // end, so the claim is made against the SOURCE.
    const source = readFileSync(
      join(process.cwd(), "src/services/commerce/sale-rules/registry.ts"),
      "utf8",
    );
    const body = source.slice(
      source.indexOf("export function dependencySatisfied("),
      source.indexOf("export function optionsFor("),
    );
    expect(body).toContain("return conditionMet(");
    expect(body, "the array comparison belongs to the shared evaluator now").not.toContain(
      "JSON.stringify",
    );
  });
});

describe("what is NOT retired says why, beside itself (T58.8 AC 4)", () => {
  const source = readFileSync(
    join(process.cwd(), "src/services/commerce/sale-rules/registry.ts"),
    "utf8",
  );

  it("🔴 each kept capability names the shared mechanism and what it cannot express", () => {
    // A reason in a merge request is a reason nobody reads again. Each of the
    // three lives beside the code it explains, and each says the same two
    // things: which shared mechanism it declined, and what that mechanism
    // cannot say.
    for (const [what, marker] of [
      ["panel permission", "export function panelPermitted("],
      ["option sources", "export function optionsFor("],
      ["panel grouping", "function comparePanels("],
    ] as const) {
      const at = source.indexOf(marker);
      expect(at, `${what} is gone — update this guard`).toBeGreaterThan(0);
      // The doc comment immediately above it.
      const preamble = source.slice(Math.max(0, at - 1400), at);
      expect(preamble, `${what} has no stated reason`).toContain("NOT retired");
      expect(preamble, `${what} does not say what the shared mechanism cannot express`).toContain(
        "cannot express",
      );
    }
  });
});
