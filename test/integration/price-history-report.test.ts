import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { getReport, allReports, reportsForGrants } =
  await import("../../src/services/reports/registry.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { orgScopeFor } = await import("../../src/services/authz/scope.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { foldPriceObservation } =
  await import("../../src/repositories/catalog/price-history.repository.js");
const { composeFirstParty } = await import("../helpers/composition.js");

// The reports are the modules' (M76 D76.4): this file runs them with no app.
await composeFirstParty();

/**
 * `catalog.price_history` — the surface that reads the capture (M55 T55.3).
 *
 * It is a DECLARED report, so it is exercised through the engine rather than by
 * calling `run`: everything worth asserting here — the narrowing, the cache
 * key, the permission gate, the export columns — belongs to the engine, and a
 * direct call would test the arithmetic while proving none of it.
 */

const KEY = "catalog.price_history";
const ACTOR = (grants: string[], organizationId = ROOT_ORGANIZATION_ID) => ({
  id: "operator-1",
  organizationId,
  grants,
});
const WINDOW = { from: "2026-09-01", to: "2026-09-30" };
const uid = () => Math.random().toString(36).slice(2, 10);

beforeEach(async () => {
  await resetDatabase();
  // Reports are cached and Redis outlives the truncation, so a case would
  // otherwise be served the previous one's answer under the same key.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "prices");
});

async function organization(key: string): Promise<string> {
  const org = await prisma.organization.create({ data: { key: `${key}-${uid()}`, name: key } });
  return org.id;
}

async function entryWithBars(
  title: string,
  bars: { day: string; list: number; effective?: number; currency?: string }[],
  organizationId?: string,
) {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Products", kind: "COLLECTION" },
  });
  const slug = `${title}-${uid()}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title,
      slug,
      urlEncode: slug,
      locale: "en",
      status: "PUBLISHED",
      data: {},
      ...(organizationId ? { organizationId } : {}),
    },
  });
  for (const bar of bars) {
    const currency = bar.currency ?? "EUR";
    await prisma.currency.upsert({
      where: { code: currency },
      create: { code: currency, name: currency, symbol: currency, isDefault: currency === "EUR" },
      update: {},
    });
    await foldPriceObservation(prisma, {
      entryId: entry.id,
      currencyCode: currency,
      day: bar.day,
      listMinor: bar.list,
      effectiveMinor: bar.effective ?? bar.list,
      at: new Date(`${bar.day}T09:00:00.000Z`),
    });
  }
  return entry;
}

function runIt(grants: string[], filters: Record<string, unknown> = {}, granularity = "day") {
  return runReport(
    { key: KEY, ...WINDOW, granularity: granularity as "day" | "month", filters },
    ACTOR(grants),
  );
}

describe("M55 T55.3 — registered like every other report (AC1)", () => {
  it("is in the registry exactly once, under its own key", () => {
    expect(getReport(KEY)).toBeDefined();
    expect(allReports().filter((r) => r.key === KEY)).toHaveLength(1);
  });

  it("declares the cache dataset that has no invalidation hook, on purpose", () => {
    // `prices` is the second such dataset after `notifications`, and the
    // argument is in REPORT_DATASETS. Asserted here because the definition
    // choosing `inventory` instead would silently acquire an invalidation it
    // does not want: a price edit would retire a closed period's aggregate.
    expect(getReport(KEY)?.cachePolicy.dataset).toBe("prices");
  });
});

describe("M55 T55.3 — one row per (entry, currency, period) (AC2)", () => {
  it("keeps two currencies of one product apart and converts neither", async () => {
    const entry = await entryWithBars("chair", [
      { day: "2026-09-03", list: 1200, currency: "EUR" },
      { day: "2026-09-03", list: 190000, currency: "JPY" },
    ]);

    const out = await runIt(["inventory.report"]);

    const rows = out.rows.filter((r) => r.entryId === entry.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [r.currency, r.listCloseMinor])).toEqual([
      ["EUR", 1200],
      ["JPY", 190000],
    ]);
    // 190000 JPY is not 190000 EUR and neither became the other. A converted
    // series would move every historical figure whenever the rate did.
    expect(out.meta?.currencyRule).toContain("never converted");
  });

  it("reports the authored and the campaign-effective series side by side", async () => {
    const entry = await entryWithBars("desk", [{ day: "2026-09-03", list: 1200, effective: 900 }]);

    const out = await runIt(["inventory.report"], { entryId: entry.id });

    expect(out.rows[0]).toMatchObject({
      listOpenMinor: 1200,
      listCloseMinor: 1200,
      effectiveOpenMinor: 900,
      effectiveCloseMinor: 900,
    });
  });
});

describe("M55 T55.3 — a gap is absent, not zero (AC3)", () => {
  it("emits no row for a day nothing was observed on, and says what a gap means", async () => {
    const entry = await entryWithBars("lamp", [
      { day: "2026-09-03", list: 1200 },
      { day: "2026-09-06", list: 1200 },
    ]);

    const out = await runIt(["inventory.report"], { entryId: entry.id });

    // Two rows across a four-day span. A zero-filled series would show this
    // product being given away on the 4th and 5th.
    expect(out.rows.map((r) => r.period)).toEqual(["2026-09-03", "2026-09-06"]);
    expect(out.rows.every((r) => (r.listCloseMinor as number) > 0)).toBe(true);
    expect(out.meta?.sparseNote).toContain("absent rather than zero");
    expect(entry.id).toBeTruthy();
  });
});

describe("M55 T55.3 — a coarser period is rolled up, never averaged (AC4)", () => {
  it("takes the first open, the last close and the extremes across three days", async () => {
    // Deliberately chosen so every figure differs from the naive average:
    // the averages would be open 1100, close 1100, high 1300, low 900.
    const entry = await entryWithBars("rug", [
      { day: "2026-09-03", list: 1000 },
      { day: "2026-09-04", list: 1500 },
      { day: "2026-09-05", list: 800 },
    ]);

    const out = await runIt(["inventory.report"], { entryId: entry.id }, "month");

    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({
      period: "2026-09",
      listOpenMinor: 1000, // the FIRST day's open, not the mean 1100
      listHighMinor: 1500,
      listLowMinor: 800,
      listCloseMinor: 800, // the LAST day's close
      samples: 3,
    });
    expect(out.meta?.rollupRule).toContain("Nothing is averaged");
  });

  it("does not depend on the loader's row order for which day is first", async () => {
    // The open/close are decided by comparing DAYS. A rollup that trusted
    // arrival order would break the first time a second ORDER BY column
    // appeared, and would break silently.
    const entry = await entryWithBars("stool", [
      { day: "2026-09-20", list: 700 },
      { day: "2026-09-02", list: 1400 },
      { day: "2026-09-11", list: 1000 },
    ]);

    const out = await runIt(["inventory.report"], { entryId: entry.id }, "month");

    expect(out.rows[0]).toMatchObject({ listOpenMinor: 1400, listCloseMinor: 700 });
  });
});

describe("M55 T55.3 — meta says what the numbers cannot (AC5)", () => {
  it("carries samples, capturedSince, and that nothing before it can be recovered", async () => {
    await entryWithBars("shelf", [
      { day: "2026-09-03", list: 1200 },
      { day: "2026-09-04", list: 1300 },
    ]);

    const out = await runIt(["inventory.report"]);

    expect(out.meta).toMatchObject({ samples: 2, seriesCount: 1, capturedSince: "2026-09-03" });
    expect(String(out.meta?.capturedSinceNote)).toContain("nothing can be recovered");
  });

  it("reports capturedSince as null when the instance has captured nothing", async () => {
    const out = await runIt(["inventory.report"]);
    expect(out.rows).toEqual([]);
    expect(out.meta?.capturedSince).toBeNull();
  });
});

describe("M55 T55.3 — the permission gate has two halves (AC6)", () => {
  it("is absent from the catalogue for a caller holding no report permission", () => {
    const visible = (grants: string[]) => reportsForGrants(allReports(), grants).map((r) => r.key);
    expect(visible(["content.entry.list"])).not.toContain(KEY);
    // The premise: the filter DOES list this report for somebody, so an empty
    // catalogue is not what made the assertion above pass.
    expect(visible(["inventory.report"])).toContain(KEY);
  });

  it("refuses a direct run for the same caller \u2014 indistinguishably from an unknown key", async () => {
    // \u{1F534} The two halves are now the SAME refusal (#998). A 403 here would
    // recover exactly what the catalogue filter above withholds, one guess at a
    // time; the premise for this assertion is the test above, which pins that
    // the key IS listed for somebody.
    await expect(runIt(["content.entry.list"])).rejects.toMatchObject({
      statusCode: 404,
      messageKey: "report.unknown_report",
    });
  });

  it("refuses an :own grant rather than widening it", async () => {
    // A price bar has no operator-owner column: what a product cost is the
    // shop's fact, not the fact of whoever last edited the price.
    await expect(runIt(["inventory.report:own"])).rejects.toMatchObject({ statusCode: 403 });
  });
});

describe("M55 T55.3 — organisation narrowing, premise asserted first (AC7)", () => {
  it("narrows to the caller's organisation and widens on :all_orgs", async () => {
    const other = await organization("beta");
    await entryWithBars("mine", [{ day: "2026-09-03", list: 1200 }]);
    await entryWithBars("theirs", [{ day: "2026-09-03", list: 900 }], other);

    // THE PREMISE, asserted before anything is concluded from it. `parseGrant`
    // takes `lastIndexOf(":")`, so a grant carrying two suffixes matches
    // nothing and a narrowing test would pass while proving only that a
    // malformed string reaches no rows.
    expect(
      orgScopeFor(["inventory.report:all_orgs"], "inventory.report"),
      "the premise: this grant reaches every organisation",
    ).toBe("all_orgs");
    expect(orgScopeFor(["inventory.report"], "inventory.report")).toBe("own_org");

    const narrow = await runIt(["inventory.report"]);
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "prices");
    const wide = await runIt(["inventory.report:all_orgs"]);

    expect(narrow.rows.map((r) => r.listCloseMinor)).toEqual([1200]);
    expect(wide.rows.map((r) => r.listCloseMinor).sort()).toEqual([1200, 900].sort());
  });
});

describe("M55 T55.3 — the money columns declare their currency (AC8)", () => {
  it("gives every money column a currencyKey pointing at the row's own currency", () => {
    const def = getReport(KEY)!;
    const money = def.columns.filter((c) => c.type === "money");
    expect(money.length).toBe(8);
    for (const column of money) {
      // Without this the CSV renders 190000 for a JPY price as if it were
      // 1900.00 — the minor unit is a property of the currency, and the
      // currency is a property of the ROW rather than of the report.
      expect(column.currencyKey, `${column.key} has no currencyKey`).toBe("currency");
    }
  });
});
