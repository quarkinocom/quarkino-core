import { describe, expect, it } from "vitest";
import { defineReport } from "../../src/services/reports/define.js";
import { allReports } from "../../src/services/reports/registry.js";
import type { ReportDefinition } from "../../src/services/reports/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The reports are the modules' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * What a report costs to declare (M59 T59.1).
 *
 * M43 built this factory against a precedent that shipped the framework and
 * two reports in six years, and kept it small on purpose: "what it costs to
 * add a report is the thing under design here". M59 then arrives wanting five
 * new capabilities — drill-through, anomaly thresholds, annotations,
 * favourites, freshness — each of which has an obvious implementation that
 * puts one more field on every definition. Four polite reasons in a row is how
 * the precedent's outcome is reached without anybody deciding to.
 *
 * So the cost is measured rather than claimed, and it is measured in the only
 * unit that matters: the set of fields a definition MUST state. An optional
 * field is free — the eleven existing reports and every future one ignore it.
 * A required one is a tax collected from all of them.
 *
 * This is not a prohibition. It is a conversation trigger: a required field
 * added here fails this test in two directions at once, and the merge request
 * that adds it has to say which field, and why it could not be optional.
 */

/**
 * The fields of `T` that a literal must state.
 *
 * `-?` strips the optionality so every key is present in the mapped type, and
 * `Pick<T, K>` is then compared against the empty object: an OPTIONAL member
 * makes `{ k?: V }`, which the empty object satisfies, so the key maps to
 * `never` and falls out of the union. A required member does not.
 */
type RequiredKeys<T> = {
  [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K;
}[keyof T];

/**
 * Mutual assignability, as a type. `[A] extends [B]` on both sides rather than
 * `A extends B`, because a bare conditional over a union distributes and would
 * be satisfied by any single member of it.
 */
type ExactlyTheSame<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

/**
 * The pinned set. Eleven fields, as at M43 — the baseline this milestone's
 * four new reports were built under.
 */
const REQUIRED_FIELDS = [
  "key",
  "label",
  "category",
  "permission",
  "filterSchema",
  "defaultRangeDays",
  "granularities",
  "cachePolicy",
  "scope",
  "columns",
  "run",
] as const;

/**
 * The type-level half of AC 1, and the half that cannot be argued with.
 *
 * A required field added to `ReportDefinition` makes this assignment fail
 * `tsc` naming the field, whether or not anybody runs the suite — which
 * matters because vitest transpiles without typechecking, so a runtime
 * assertion alone would be green in the editor of the person adding it.
 */
const REQUIRED_FIELD_SET_IS_EXACT: ExactlyTheSame<
  RequiredKeys<ReportDefinition>,
  (typeof REQUIRED_FIELDS)[number]
> = true;

/**
 * The smallest report that is legal — AC 2.
 *
 * This literal IS the cost, written where a reader can see it rather than
 * described. It states every required field and not one optional one, it
 * compiles, and `defineReport` accepts it: a definition can be this small and
 * still be served by every endpoint, cached, scoped and exported.
 *
 * Keep it minimal deliberately. The moment this literal grows a field, the
 * cost of adding a report has grown, and that is the event this file exists to
 * make visible.
 */
const MINIMAL_REPORT: ReportDefinition = {
  key: "commerce.minimal_example",
  label: "Minimal example",
  category: "commerce",
  permission: "orders.report",
  filterSchema: { type: "object", properties: {}, additionalProperties: false },
  defaultRangeDays: 30,
  granularities: ["month"],
  cachePolicy: { dataset: "orders", openPeriodTtlSeconds: 60 },
  scope: {
    kind: "scoped",
    permission: "orders.report",
    ownerNote: "Nothing here has an operator-owner column; an :own grant is refused, not widened.",
  },
  columns: [{ key: "period", label: "Period", type: "text" }],
  run: () => Promise.resolve({ rows: [] }),
};

/**
 * How many reports are registered.
 *
 * Pinned so a report DELETED to make one of the numbers above look better is
 * visible in the same diff as the deletion (AC 4). M43 shipped eleven, which
 * is the baseline this milestone starts from; each report M59 adds raises it
 * by one in the same commit as the definition.
 *
 * 11 → 12: `people.cohort_retention` (T59.5).
 * 12 → 13: `notifications.delivery_analytics` (T59.6).
 * 13 → 14: `catalog.block_usage` (T59.7).
 * 14 → 15: `people.membership` (T59.8).
 * 15 → 16: `links.short_link_campaigns` (M65 T65.3, #499).
 * 16 → 17: `content.reading_depth` (M66 T66.2, #427) — a completion rate rather
 *          than an average depth, which is the whole point of it.
 * 17 → 18: `commerce.margin` (M67 T67.3, #400) — the first report gated on
 *          `inventory_cost.report` rather than `orders.report`, because a margin
 *          report discloses buying price to anybody who can subtract.
 */
const REGISTERED_REPORTS = 18;

describe("the cost of adding a report (M59 T59.1)", () => {
  it("requires exactly eleven fields, and no more", () => {
    // The runtime half of AC 1. The type-level check above catches a required
    // field that nobody wrote down; this catches one that was written into the
    // minimal literal to satisfy `tsc` without being pinned here — which is
    // the shape the change actually arrives in, because `tsc` is what fails
    // first and the literal is the obvious place to fix it.
    expect(Object.keys(MINIMAL_REPORT).sort()).toEqual([...REQUIRED_FIELDS].sort());
    expect(REQUIRED_FIELD_SET_IS_EXACT).toBe(true);
  });

  it("accepts the minimal declaration — the cost is real, not notional", () => {
    // A literal that type-checks but that the factory refuses would be a
    // measurement of nothing. Every boot guard runs over this.
    const def = defineReport({ ...MINIMAL_REPORT });
    expect(def.key).toBe("commerce.minimal_example");
    expect(Object.isFrozen(def)).toBe(true);
  });

  it("declares no optional field it does not need", () => {
    const declared = new Set(Object.keys(MINIMAL_REPORT));
    for (const field of REQUIRED_FIELDS) expect(declared.has(field)).toBe(true);
    expect(declared.size).toBe(REQUIRED_FIELDS.length);
  });

  it("registers the expected number of reports", () => {
    expect(allReports()).toHaveLength(REGISTERED_REPORTS);
  });
});
