import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The reports in the reader's language (#20 D14, D-012 G; backlog 1474).
 *
 * A report names its label, description, columns and series as messages of
 * the unit that contributes it; a heading names its label. The words are put
 * in the reader's language on the way out, after the report cache: L1 of the
 * run is the claim with teeth, one cached result read in two languages.
 */

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { makeFiscalOrder } = await import("../../helpers/fiscal.js");

let app: FastifyInstance;
let cookie: string;
let adminId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  const admin = await asAdmin(app);
  cookie = admin.cookie;
  adminId = admin.id;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

const PERSIAN = /[\u0600-\u06FF]/;
const REVENUE = "commerce.revenue_over_time";
const WINDOW = "from=2026-05-01&to=2026-05-31&granularity=day";

const get = (url: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

interface Labelled {
  key: string;
  label: string;
  labelKey: string | null;
}

interface FilterSchema {
  properties: Record<
    string,
    { label: string; labelKey: string | null; description?: string; options?: { label: string }[] }
  >;
}

describe("GET /admin/reports/ — the catalogue in the reader's language", () => {
  it("🔴 L1 — labels, descriptions, columns, series and headings are Persian in fa, with their keys", async () => {
    const fa = await get("/admin/reports/", "fa");
    expect(fa.statusCode).toBe(200);
    const revenue = fa.json().reports.find((r: { key: string }) => r.key === REVENUE);
    expect(revenue).toMatchObject({
      label: "درآمد در طول زمان",
      labelKey: "commerce_report.commerce_revenue_over_time.label",
      descriptionKey: "commerce_report.commerce_revenue_over_time.description",
    });
    expect(revenue.description).toMatch(PERSIAN);
    const period = revenue.columns.find((c: Labelled) => c.key === "period");
    expect(period).toMatchObject({ label: "دوره", labelKey: "commerce_report.field.period" });
    for (const column of revenue.columns as Labelled[])
      expect(column.label, column.key).toMatch(PERSIAN);
    for (const series of revenue.series as Labelled[]) {
      expect(series.labelKey, series.key).not.toBeNull();
      expect(series.label, series.key).toMatch(PERSIAN);
    }

    const headings: Labelled[] = fa.json().categories;
    const listed = new Set(fa.json().reports.map((r: { category: string }) => r.category));
    expect(new Set(headings.map((h) => h.key)), "one heading per category listed").toEqual(listed);
    expect(headings.find((h) => h.key === "tax")).toEqual({
      key: "tax",
      label: "مالیات",
      labelKey: "kernel_report.category.tax",
    });

    const en = await get("/admin/reports/", "en");
    const enRevenue = en.json().reports.find((r: { key: string }) => r.key === REVENUE);
    expect(enRevenue.label).toBe("Revenue over time");
    expect(enRevenue.columns.find((c: Labelled) => c.key === "period").label).toBe("Period");
  });

  it("🔴 L2 — every filter, its description and its values are Persian in fa and English in en", async () => {
    const read = async (locale: string) => {
      const res = await get("/admin/reports/", locale);
      expect(res.statusCode).toBe(200);
      const reports = res.json().reports as { key: string; filterSchema: FilterSchema }[];
      return reports.flatMap((report) =>
        Object.entries(report.filterSchema.properties).map(([key, filter]) => ({
          where: `${report.key} ${key}`,
          filter,
        })),
      );
    };
    const fa = await read("fa");
    expect(fa.length).toBeGreaterThan(30);
    for (const { where, filter } of fa) {
      expect(filter.labelKey, where).not.toBeNull();
      expect(filter.label, where).toMatch(PERSIAN);
      expect(filter.description, where).toMatch(PERSIAN);
      for (const option of filter.options ?? []) expect(option.label, where).toMatch(PERSIAN);
    }

    // Read after the Persian: no word of one answer is left for the next.
    const en = await read("en");
    expect(en.map(({ where }) => where)).toEqual(fa.map(({ where }) => where));
    for (const { where, filter } of en) expect(filter.label, where).not.toMatch(PERSIAN);
    expect(en.find(({ where }) => where === "commerce.best_sellers measure")!.filter).toEqual({
      type: "string",
      enum: ["revenue", "units"],
      default: "revenue",
      label: "Rank by",
      labelKey: "commerce_report.filter.measure.label",
      description: "What decides the order. Both figures are always shown.",
      descriptionKey: "commerce_report.filter.measure.description",
      options: [
        {
          value: "revenue",
          label: "Revenue",
          labelKey: "commerce_report.filter.measure.option.revenue",
        },
        {
          value: "units",
          label: "Units sold",
          labelKey: "commerce_report.filter.measure.option.units",
        },
      ],
    });
  });
});

describe("GET /admin/reports/{key} — a run in the reader's language", () => {
  it("🔴 L1 — one cached run, read in fa and then en, is in each reader's language", async () => {
    await makeFiscalOrder({
      number: "LBL-1",
      paidAt: new Date("2026-05-10T10:00:00.000Z"),
      countryCode: "DE",
      lines: [{ title: "Tote", unitPriceMinor: 12200, netMinor: 10000, taxMinor: 2200 }],
    });
    const fresh = await get(`/admin/reports/${REVENUE}?${WINDOW}&refresh=hard`, "fa");
    expect(fresh.statusCode).toBe(200);
    expect(fresh.json().cache.cached).toBe(false);

    const en = await get(`/admin/reports/${REVENUE}?${WINDOW}`, "en");
    expect(en.json().cache.cached, "the English read must be the cached result").toBe(true);
    expect(en.json().label).toBe("Revenue over time");
    expect(en.json().columns.find((c: Labelled) => c.key === "period").label).toBe("Period");
    const enSeries: Labelled[] = en.json().series;
    expect(enSeries.length, "the report charts: the series must be there").toBeGreaterThan(0);
    for (const series of enSeries) expect(series.label, series.key).not.toMatch(PERSIAN);

    const fa = await get(`/admin/reports/${REVENUE}?${WINDOW}`, "fa");
    expect(fa.json().cache.cached).toBe(true);
    expect(fa.json()).toMatchObject({
      label: "درآمد در طول زمان",
      labelKey: "commerce_report.commerce_revenue_over_time.label",
    });
    expect(fa.json().columns.find((c: Labelled) => c.key === "period")).toMatchObject({
      label: "دوره",
      labelKey: "commerce_report.field.period",
    });
    for (const series of fa.json().series as Labelled[]) {
      expect(series.label, series.key).toMatch(PERSIAN);
      expect(series.labelKey, series.key).not.toBeNull();
    }
  });
});

describe("a refused filter, in the reader's language", () => {
  const refused = async (url: string, locale: string) => {
    const res = await get(url, locale);
    expect(res.statusCode).toBe(400);
    return res.json().error as { key: string; message: string; details: unknown };
  };
  const BEST = "/admin/reports/commerce.best_sellers?from=2026-05-01&to=2026-05-31";

  it("🔴 L3 — a wrong value names the filter, the report and the choices by their labels; the keys are in `details`", async () => {
    const fa = await refused(`${BEST}&measure=profit`, "fa");
    expect(fa).toMatchObject({
      key: "report.filter_invalid",
      message:
        "فیلتر «رتبه‌بندی بر اساس» در گزارش «پرفروش‌ترین‌ها» باید یکی از این‌ها باشد: درآمد و تعداد فروخته‌شده.",
      details: { report: "commerce.best_sellers", filter: "measure" },
    });
    const en = await refused(`${BEST}&measure=profit`, "en");
    expect(en.message).toBe(
      "The filter “Rank by” on “Best sellers” must be one of: Revenue and Units sold.",
    );
    expect((await refused(`${BEST}&limit=1000`, "en")).message).toBe(
      "The filter “Number of rows” on “Best sellers” must be 500 or less.",
    );
    expect((await refused(`${BEST}&limit=ten`, "fa")).message).toBe(
      "فیلتر «تعداد ردیف» در گزارش «پرفروش‌ترین‌ها» باید عدد باشد.",
    );
  });

  it("L4 — a filter the report does not have is named as it was sent, for it has no label", async () => {
    expect(await refused(`${BEST}&colour=red`, "en")).toMatchObject({
      key: "report.unknown_filter",
      message: "The report “Best sellers” does not accept a filter called “colour”.",
      details: { report: "commerce.best_sellers", filter: "colour" },
    });
  });
});

describe("the figures a schedule may watch", () => {
  it("🔴 L5 — `alertMetrics` stays a list of keys, and `alertMetricLabels` names each in the reader's language", async () => {
    const read = async (locale: string) =>
      (await get("/admin/reports/", locale))
        .json()
        .reports.find((r: { key: string }) => r.key === REVENUE);
    const fa = await read("fa");
    expect(fa.alertMetrics).toEqual(["windowGrossMinor", "windowNetMinor", "windowOrders"]);
    expect(fa.alertMetricLabels).toEqual([
      { key: "windowGrossMinor", label: "ناخالص", labelKey: "commerce_report.field.gross" },
      { key: "windowNetMinor", label: "خالص", labelKey: "commerce_report.field.net" },
      { key: "windowOrders", label: "سفارش‌ها", labelKey: "commerce_report.field.orders" },
    ]);
    expect((await read("en")).alertMetricLabels[0].label).toBe("Gross");
  });

  it("🔴 L6 — a rule on another figure is told which may be watched, by their names", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/report-schedules/",
      headers: { cookie, "accept-language": "en" },
      payload: {
        name: "Weekly",
        reportKey: REVENUE,
        cadence: "WEEKLY",
        dayOfWeek: 1,
        recipientIds: [adminId],
        anomalyRule: {
          metric: "nothing",
          comparison: "previous_period",
          band: { belowPercent: 10 },
          reAlert: "once_until_recovered",
        },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({
      key: "report_schedule.anomaly_unknown_metric",
      message:
        "That is not a figure of this report that can be watched. It watches: Gross, Net, and Orders.",
      details: {
        report: REVENUE,
        metrics: ["windowGrossMinor", "windowNetMinor", "windowOrders"],
      },
    });
  });
});
