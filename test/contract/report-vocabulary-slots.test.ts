import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { KERNEL_BACK_OFFICE } from "../../src/modules/kernel/back-office.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { defineReport } from "../../src/services/reports/define.js";
import { reportsChanged } from "../../src/services/reports/invalidation.js";
import { allReports } from "../../src/services/reports/registry.js";
import {
  CLOSED_PERIOD_TTL,
  invalidateReportDataset,
} from "../../src/services/reports/report-cache.js";
import {
  REPORT_CATEGORIES,
  REPORT_DATASETS,
  type ReportDefinition,
} from "../../src/services/reports/types.js";
import {
  KERNEL_REPORT_CATEGORIES,
  KERNEL_REPORT_DATASETS,
  defineReportCategory,
  defineReportDataset,
  reportCategories,
  reportDataset,
  reportDatasets,
  type ReportCategoryDefinition,
  type ReportDatasetDefinition,
} from "../../src/services/reports/vocabulary.js";
import {
  sampleReportCategory,
  sampleReportDataset,
} from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { asDeveloper } from "../helpers/actors.js";
import { resetDatabase } from "../helpers/db.js";

/**
 * The `reportDatasets` and `reportCategories` slots' contract (M81 T81.19).
 *
 * A report is cached by a dataset and stands under a category, and both were
 * the kernel's tuples. A unit declares its own; the kernel contributes the
 * ones it had. The probe below is a module made here with a dataset, a
 * category and a report on them, composed into a running app: what is
 * asserted is that the engine runs it, caches it, and retires a closed
 * period the way the dataset's declaration says.
 */

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const probe = (contributes: Contributions, id = "probe_reports") =>
  defineModule({
    id,
    label: "Probe reports",
    description: "Declares report vocabulary, to be composed or refused.",
    dependsOn: [],
    contributes,
  });
const refusal = (...modules: ModuleDefinition[]): string | null => {
  try {
    compose(...modules);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
};

const dataset = (
  key: string,
  invalidation: ReportDatasetDefinition["invalidation"] = {
    kind: "epoch",
    bumpedBy: ["recordReading"],
  },
): ReportDatasetDefinition => ({ key, description: "Readings.", invalidation });

const READINGS = defineReportDataset({
  key: "probe_reports.readings",
  description: "Readings.",
  invalidation: { kind: "epoch", bumpedBy: ["recordReading"] },
});
const LEDGER = defineReportDataset({
  key: "probe_reports.ledger",
  description: "A ledger of readings.",
  invalidation: { kind: "append_only", reason: "Written once, never revised." },
});
const CATEGORY = defineReportCategory({ key: "probe_reports.readings", label: "Readings" });

/** What the probe's table holds, and how often each report was computed. */
const state = { readings: 0, runs: { readings: 0, ledger: 0 } };

const reportOn = (
  key: "readings" | "ledger",
  changes: Partial<ReportDefinition> = {},
): ReportDefinition =>
  defineReport({
    key: `probe_reports.${key}`,
    label: `Probe ${key}`,
    category: CATEGORY.key,
    permission: "audit.report",
    filterSchema: { type: "object", properties: {}, additionalProperties: false },
    defaultRangeDays: 30,
    granularities: ["month"],
    cachePolicy: {
      dataset: key === "readings" ? READINGS.key : LEDGER.key,
      openPeriodTtlSeconds: 60,
    },
    scope: { kind: "unscoped", reason: "a counter of the probe, the same for everybody" },
    columns: [{ key: "readings", label: "Readings", type: "integer" }],
    run: () => {
      state.runs[key] += 1;
      return Promise.resolve({ rows: [{ readings: state.readings }] });
    },
    ...changes,
  });

const readingsReport = reportOn("readings");
const ledgerReport = reportOn("ledger");
const probeModule = probe({
  reportDatasets: [READINGS, LEDGER],
  reportCategories: [CATEGORY],
  reports: [readingsReport, ledgerReport],
});

describe("what a definition is held to", () => {
  it("accepts a dataset of either kind and a category, and returns each frozen", () => {
    expect(Object.isFrozen(READINGS)).toBe(true);
    expect(LEDGER.invalidation).toEqual({
      kind: "append_only",
      reason: "Written once, never revised.",
    });
    expect(CATEGORY).toEqual({ key: "probe_reports.readings", label: "Readings" });
    expect(Object.isFrozen(CATEGORY)).toBe(true);
  });

  it("refuses a key that is neither a lower-case word nor `<unit>.<name>`", () => {
    for (const key of ["", "Readings", "probe.readings.daily", "probe-readings", "9lives"]) {
      expect(() => defineReportDataset(dataset(key)), key).toThrow(/its key is a lower-case word/);
      expect(() => defineReportCategory({ key, label: "x" }), key).toThrow(
        /its key is a lower-case word/,
      );
    }
  });

  it("refuses a dataset that does not say how a closed period is invalidated", () => {
    expect(() =>
      defineReportDataset({ key: "probe.x", description: "x", invalidation: undefined as never }),
    ).toThrow(/it must say how a closed period is invalidated/);
    expect(() => defineReportDataset(dataset("probe.x", { kind: "sometimes" } as never))).toThrow(
      /it must say how a closed period is invalidated/,
    );
  });

  it("refuses an append-only dataset with no reason, and an epoch one naming no writing path", () => {
    expect(() =>
      defineReportDataset(dataset("probe.x", { kind: "append_only", reason: " " })),
    ).toThrow(/gives the reason a closed period of it cannot change/);
    expect(() => defineReportDataset(dataset("probe.x", { kind: "epoch", bumpedBy: [] }))).toThrow(
      /names the writing paths that call `reportsChanged`/,
    );
    expect(() =>
      defineReportDataset(dataset("probe.x", { kind: "epoch", bumpedBy: [""] })),
    ).toThrow(/names the writing paths/);
  });

  it("refuses a dataset with no description and a category with no label", () => {
    expect(() => defineReportDataset({ ...dataset("probe.x"), description: "" })).toThrow(
      /which tables it stands for/,
    );
    expect(() => defineReportCategory({ key: "probe.x", label: "" })).toThrow(
      /it must have a label/,
    );
  });

  it("a report still refuses a bare word outside the kernel's, where its file is imported", () => {
    expect(() => reportOn("readings", { category: "misc" as never })).toThrow(
      /unknown category: "misc"/,
    );
    expect(() =>
      reportOn("readings", {
        cachePolicy: { dataset: "guesswork" as never, openPeriodTtlSeconds: 60 },
      }),
    ).toThrow(/unknown cache dataset/);
  });
});

describe("the kernel's four and five, through the slots", () => {
  it("no existing key changes: the datasets and the categories are the ones they were", () => {
    expect([...REPORT_DATASETS]).toEqual(["orders", "inventory", "notifications", "prices"]);
    expect([...REPORT_CATEGORIES]).toEqual(["commerce", "catalog", "people", "tax", "operations"]);
    expect(KERNEL_REPORT_DATASETS.map((entry) => entry.key)).toEqual([...REPORT_DATASETS]);
    expect(KERNEL_REPORT_CATEGORIES.map((entry) => entry.key)).toEqual([...REPORT_CATEGORIES]);
  });

  it("the kernel contributes them, and they compose in its order", () => {
    expect(KERNEL_BACK_OFFICE.reportDatasets).toBe(KERNEL_REPORT_DATASETS);
    expect(KERNEL_BACK_OFFICE.reportCategories).toBe(KERNEL_REPORT_CATEGORIES);
    const composed = compose();
    expect(
      composed
        .slot<ReportDatasetDefinition>("reportDatasets")
        .owned.map((owned) => [owned.owner, owned.entry.key]),
    ).toEqual(REPORT_DATASETS.map((key) => ["kernel", key]));
    expect(
      composed
        .slot<ReportCategoryDefinition>("reportCategories")
        .owned.map((owned) => [owned.owner, owned.entry.key]),
    ).toEqual(REPORT_CATEGORIES.map((key) => ["kernel", key]));
  });

  it("each dataset says what its comment always said: two are bumped, two cannot change", () => {
    const kinds = Object.fromEntries(
      KERNEL_REPORT_DATASETS.map((entry) => [entry.key, entry.invalidation.kind]),
    );
    expect(kinds).toEqual({
      orders: "epoch",
      inventory: "epoch",
      notifications: "append_only",
      prices: "append_only",
    });
  });

  it("with nothing composed the registries answer with the kernel's, as a script reads them", () => {
    expect(reportDatasets()).toEqual([...KERNEL_REPORT_DATASETS]);
    expect(reportCategories()).toEqual([...KERNEL_REPORT_CATEGORIES]);
    expect(reportDataset(READINGS.key)).toBeUndefined();
  });
});

describe("what composes", () => {
  it("composes a unit's dataset and category after the kernel's, and its report under them", () => {
    runInComposition(compose(probeModule), () => {
      expect(reportDataset(READINGS.key)).toBe(READINGS);
      expect(reportDatasets().map((entry) => entry.key)).toEqual([
        ...REPORT_DATASETS,
        READINGS.key,
        LEDGER.key,
      ]);
      expect(reportCategories().at(-1)).toBe(CATEGORY);
      // The kernel's categories first and in their order, the module's after.
      expect(allReports().slice(-2)).toEqual([readingsReport, ledgerReport]);
    });
    runInComposition(compose(sampleModule), () => {
      expect(reportDataset(sampleReportDataset.key)).toBe(sampleReportDataset);
      expect(reportCategories()).toContain(sampleReportCategory);
    });
  });

  it("refuses a report on a dataset, or under a category, no composed unit declares", () => {
    expect(refusal(probe({ reportCategories: [CATEGORY], reports: [readingsReport] }))).toMatch(
      /cached by the dataset "probe_reports\.readings", which no unit composed here declares/,
    );
    expect(refusal(probe({ reportDatasets: [READINGS], reports: [readingsReport] }))).toMatch(
      /stands under the category "probe_reports\.readings", which no unit composed here declares/,
    );
  });

  it("AC4: a dataset or a category two units declare is refused, naming both", () => {
    for (const [slot, entry] of [
      ["reportDatasets", dataset("one.shared")],
      ["reportCategories", { key: "one.shared", label: "Shared" }],
    ] as const) {
      const first = probe({ [slot]: [entry] }, "one");
      const second = probe({ [slot]: [entry] }, "two");
      expect(refusal(first), slot).toBeNull();
      const message = refusal(first, second);
      expect(message, slot).toContain(`"one.shared" is contributed to ${slot} twice`);
      expect(message, slot).toMatch(/by "one" and by "two"/);
    }
  });

  it("AC4: a module declaring one of the kernel's keys is refused the same way", () => {
    expect(refusal(probe({ reportDatasets: [dataset("orders")] }))).toMatch(
      /"orders" is contributed to reportDatasets twice: by "kernel" and by "probe_reports"/,
    );
    expect(refusal(probe({ reportCategories: [{ key: "tax", label: "Tax" }] }))).toMatch(
      /"tax" is contributed to reportCategories twice: by "kernel" and by "probe_reports"/,
    );
  });

  it("refuses a module's key in the kernel's shape, or keyed for another unit", () => {
    expect(refusal(probe({ reportDatasets: [dataset("readings")] }))).toMatch(
      /"probe_reports" declares the report dataset "readings", which is not keyed for it/,
    );
    expect(refusal(probe({ reportDatasets: [dataset("commerce.readings")] }))).toMatch(
      /declares the report dataset "commerce\.readings", which is not keyed for it/,
    );
    expect(refusal(probe({ reportCategories: [{ key: "readings", label: "R" }] }))).toMatch(
      /"probe_reports" declares the report category "readings", which is not keyed for it/,
    );
  });

  it("refuses an entry that was never held to the definition's rules, naming the unit", () => {
    const message = refusal(
      probe({ reportDatasets: [dataset("probe_reports.x", { kind: "epoch", bumpedBy: [] })] }),
    );
    expect(message).toMatch(/"probe_reports" contributes "probe_reports\.x"/);
    expect(message).toMatch(/names the writing paths/);
  });
});

describe("a module's report on its own dataset", () => {
  let app: FastifyInstance;
  let composition: Composition;
  let cookie: string;
  const CLOSED = { from: "2026-03-01", to: "2026-03-31" };

  beforeAll(async () => {
    app = await buildApp({ modules: [...FIRST_PARTY, probeModule] });
    await app.ready();
    composition = compose(probeModule);
  });
  afterAll(async () => {
    await app?.close();
    await resetDatabase();
  });
  beforeEach(async () => {
    await resetDatabase();
    state.readings = 0;
    state.runs.readings = 0;
    state.runs.ledger = 0;
    // Redis outlives the truncation: the previous case's answers are retired
    // by the engine's own counter, under both of the probe's datasets.
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, READINGS.key);
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, LEDGER.key);
    cookie = (await asDeveloper(app)).cookie;
  });

  const run = async (report: ReportDefinition) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${report.key}?from=${CLOSED.from}&to=${CLOSED.to}`,
      headers: { cookie },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
      rows: { readings: number }[];
      cache: { cached: boolean; periodClosed: boolean; ttlSeconds: number };
    };
  };

  it("is listed under its own category, after the kernel's", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/reports", headers: { cookie } });
    const listed = res.json().reports as { key: string; category: string }[];
    expect(listed.slice(-2).map((item) => [item.key, item.category])).toEqual([
      [readingsReport.key, CATEGORY.key],
      [ledgerReport.key, CATEGORY.key],
    ]);
  });

  it("AC2: it runs, and a closed period is cached: the second answer is not computed", async () => {
    state.readings = 3;
    const first = await run(readingsReport);
    expect(first.rows).toEqual([{ readings: 3 }]);
    expect(first.cache).toMatchObject({
      cached: false,
      periodClosed: true,
      ttlSeconds: CLOSED_PERIOD_TTL,
    });
    const second = await run(readingsReport);
    expect(second.cache.cached).toBe(true);
    expect(second.rows).toEqual([{ readings: 3 }]);
    // The run count, not the flag: a cache that said "hit" and computed anyway
    // would pass on the flag alone.
    expect(state.runs.readings).toBe(1);
  });

  it("AC2: an epoch dataset's closed period is retired by the bump its writing path makes", async () => {
    state.readings = 3;
    await run(readingsReport);
    // A write with no bump leaves the closed period's answer as it was: this
    // is the staleness the declaration's `bumpedBy` exists to prevent.
    state.readings = 4;
    expect((await run(readingsReport)).rows).toEqual([{ readings: 3 }]);
    expect(state.runs.readings).toBe(1);

    await runInComposition(composition, () => reportsChanged(ROOT_ORGANIZATION_ID, READINGS.key));
    const after = await run(readingsReport);
    expect(after.cache.cached).toBe(false);
    expect(after.rows).toEqual([{ readings: 4 }]);
    expect(state.runs.readings).toBe(2);
  });

  it("AC2: a bump of one dataset retires nothing cached by another", async () => {
    await run(readingsReport);
    await run(ledgerReport);
    await runInComposition(composition, () => reportsChanged(ROOT_ORGANIZATION_ID, READINGS.key));
    expect((await run(ledgerReport)).cache.cached).toBe(true);
    expect(state.runs.ledger).toBe(1);
  });

  it("AC2: an append-only dataset's closed period is never retired, and a bump of it is refused", async () => {
    state.readings = 3;
    await run(ledgerReport);
    expect(() =>
      runInComposition(composition, () => reportsChanged(ROOT_ORGANIZATION_ID, LEDGER.key)),
    ).toThrow(/"probe_reports\.ledger" is declared append-only \(Written once, never revised\.\)/);
    state.readings = 9;
    const again = await run(ledgerReport);
    expect(again.cache.cached).toBe(true);
    expect(again.rows).toEqual([{ readings: 3 }]);
    expect(state.runs.ledger).toBe(1);
  });

  it("the kernel's own datasets are held to the same rule", () => {
    expect(() => reportsChanged(ROOT_ORGANIZATION_ID, "notifications")).toThrow(
      /"notifications" is declared append-only/,
    );
    expect(() => reportsChanged(ROOT_ORGANIZATION_ID, "prices")).toThrow(/declared append-only/);
  });
});
