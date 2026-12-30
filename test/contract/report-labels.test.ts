import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { localiseFilterSchema } from "../../src/i18n/filter-labels.js";
import { allReports } from "../../src/services/reports/registry.js";
import { reportCategories } from "../../src/services/reports/vocabulary.js";
import { localiseSeries } from "../../src/services/reports/labels.js";
import type { ReportSeries } from "../../src/services/reports/types.js";
import { filterProblems } from "../helpers/filter-words.js";

/**
 * Every word the reports registry shows has a message (#20 D14, D-012 G).
 *
 * The rule the dashboard's test holds widgets to: each core entry names its
 * key, the key's `en` message is the literal, and its `fa` message is Persian.
 * A report is several entries: its label, its description, each column, each
 * series, each drill-through column, and each filter with its description and
 * its choices.
 */

const PERSIAN = /[\u0600-\u06FF]/;

const inFirstParty = (fn: () => void) => () => runInComposition(firstPartyComposition(), fn);

function problem(key: string | undefined, literal: string): string | null {
  if (!key) return "names no key";
  const en = resolveMessage(key, "en", { fallback: "" });
  if (en !== literal) return `${key} is "${en}" in en, the literal is "${literal}"`;
  if (!PERSIAN.test(resolveMessage(key, "fa", { fallback: "" })))
    return `${key} has no Persian message`;
  return null;
}

describe("a filter schema, as a catalogue answers it", () => {
  it(
    "is in the reader's language, checks what was declared, and changes no definition",
    inFirstParty(() => {
      const declared = allReports().find((def) => def.key === "commerce.best_sellers")!;
      const before = structuredClone(declared.filterSchema);

      const fa = localiseFilterSchema(declared.filterSchema, "fa").properties.measure!;
      const en = localiseFilterSchema(declared.filterSchema, "en").properties.measure!;

      expect(fa).toMatchObject({ type: "string", enum: ["revenue", "units"], default: "revenue" });
      expect(fa.label).toMatch(PERSIAN);
      expect(fa.description).toMatch(PERSIAN);
      expect(fa.options!.map((option) => option.value)).toEqual(["revenue", "units"]);
      for (const option of fa.options!) expect(option.label).toMatch(PERSIAN);
      // Asked after the Persian: a word written into the definition would show here.
      expect(en).toMatchObject({ label: "Rank by", labelKey: fa.labelKey });
      expect(declared.filterSchema).toEqual(before);
    }),
  );

  it("calls a filter that declares no word by its key, and offers an `enum` as it is", () => {
    const schema = localiseFilterSchema(
      { type: "object", properties: { size: { type: "string", enum: ["s", "m"] } } },
      "fa",
    );
    expect(schema.properties.size).toEqual({
      type: "string",
      enum: ["s", "m"],
      label: "size",
      labelKey: null,
      options: [
        { value: "s", label: "s", labelKey: null },
        { value: "m", label: "m", labelKey: null },
      ],
    });
  });
});

describe("the reports, each in the catalogue", () => {
  it(
    "every report names a label key and, with a description, a description key",
    inFirstParty(() => {
      const reports = allReports();
      expect(reports.length, "no reports composed: the test proves nothing").toBeGreaterThan(15);
      const wrong = reports.flatMap((def) =>
        [
          [def.key, problem(def.labelKey, def.label)] as const,
          ...(def.description === undefined
            ? []
            : [[`${def.key} description`, problem(def.descriptionKey, def.description)] as const]),
        ].filter(([, why]) => why !== null),
      );
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every column, series and drill-through column names a label key",
    inFirstParty(() => {
      const wrong = allReports().flatMap((def) =>
        [
          ...def.columns.map((c) => [`${def.key} column ${c.key}`, c] as const),
          ...(def.series ?? []).map((s) => [`${def.key} series ${s.key}`, s] as const),
          ...(def.drillThrough?.columns ?? []).map(
            (c) => [`${def.key} drill ${c.key}`, c] as const,
          ),
        ]
          .map(([where, entry]) => [where, problem(entry.labelKey, entry.label)] as const)
          .filter(([, why]) => why !== null),
      );
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every filter names its messages, and every value an `enum` allows has a word",
    inFirstParty(() => {
      const filters = allReports().flatMap((def) =>
        Object.entries(def.filterSchema.properties).map(
          ([key, filter]) => [`${def.key} filter ${key}`, filter] as const,
        ),
      );
      expect(filters.length, "no filters composed: the test proves nothing").toBeGreaterThan(30);
      expect(filters.flatMap(([where, filter]) => filterProblems(where, filter, problem))).toEqual(
        [],
      );
    }),
  );

  it(
    "every figure a schedule may watch names a label key",
    inFirstParty(() => {
      const metrics = allReports().flatMap((def) =>
        (def.alertMetrics ?? []).map(
          (key) => [`${def.key} metric ${key}`, def.alertMetricLabels?.[key]] as const,
        ),
      );
      expect(metrics.length, "no metric composed: the test proves nothing").toBeGreaterThan(5);
      const wrong = metrics
        .map(([where, word]) => [where, problem(word?.labelKey, word?.label ?? "")] as const)
        .filter(([, why]) => why !== null);
      expect(wrong).toEqual([]);
    }),
  );

  it(
    "every heading of the picker names a label key",
    inFirstParty(() => {
      const wrong = reportCategories()
        .map((category) => [category.key, problem(category.labelKey, category.label)] as const)
        .filter(([, why]) => why !== null);
      expect(wrong).toEqual([]);
    }),
  );
});

describe("a cached run's series", () => {
  it(
    "is relabelled from the declaration by key, and a series it does not declare is left",
    inFirstParty(() => {
      const def = allReports().find((each) => (each.series ?? []).length > 0)!;
      const spec = def.series![0]!;
      const cached: ReportSeries[] = [
        { key: spec.key, label: spec.label, axis: spec.axis, unit: spec.unit, points: [] },
        { key: "undeclared", label: "As it is", axis: "time", unit: spec.unit, points: [] },
      ];
      const fa = localiseSeries(def, cached, "fa");
      expect(fa[0]!.label).toMatch(PERSIAN);
      expect(fa[0]!.labelKey).toBe(spec.labelKey);
      expect(fa[1]).toMatchObject({ label: "As it is", labelKey: null });
      expect(cached[0]!.label, "the cached result is never changed in place").toBe(spec.label);
    }),
  );
});
