import { describe, expect, it } from "vitest";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { runInComposition } from "../../src/modules/composed.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { allReports } from "../../src/services/reports/registry.js";
import { reportCategories } from "../../src/services/reports/vocabulary.js";
import { localiseSeries } from "../../src/services/reports/labels.js";
import type { ReportSeries } from "../../src/services/reports/types.js";

/**
 * Every word the reports registry shows has a message (#20 D14, D-012 G).
 *
 * The rule the dashboard's test holds widgets to: each core entry names its
 * key, the key's `en` message is the literal, and its `fa` message is Persian.
 * A report is several entries: its label, its description, each column, each
 * series and each drill-through column.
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
