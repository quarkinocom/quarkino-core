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
  cookie = (await asAdmin(app)).cookie;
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
