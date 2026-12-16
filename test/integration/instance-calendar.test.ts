import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * One instance calendar (T62.2, #405).
 *
 * The defect this guards against was live: `taxReport` defaulted an omitted
 * `period` to UTC-Gregorian, so the dashboard's monthly grouping (which passes
 * no period) and the report API (which resolves the settings) could put the
 * SAME order in different months on an instance that had chosen the Persian
 * calendar — same data, two calendars, no error anywhere.
 *
 * Every date here sits on the calendar boundary (late March — Farvardin 1,
 * 1405 = 21 March 2026, pinned by executing Intl in this runtime) because a
 * mid-month date passes against an implementation that ignores the calendar
 * entirely (M62a exit criterion 5).
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { taxReport } = await import("../../src/services/reports/tax-report.service.js");
const { createReportSchedule } = await import("../../src/services/reports/schedule.service.js");
const { getInstanceCalendar } = await import("../../src/services/settings/report-settings.js");
const { bustLocaleConfigCache } = await import("../../src/lib/cache/locale-cache.js");

/** A paid order at the given instant — 2026-03-25 is 5 Farvardin 1405. */
async function makeOrder(number: string, paidAt: string, net = 10000, vat = 2200) {
  return prisma.order.create({
    data: {
      orderNumber: number,
      email: "buyer@x.com",
      currency: "EUR",
      subtotalCents: net,
      totalCents: net + vat,
      netCents: net,
      vatCents: vat,
      paidAt: new Date(paidAt),
      refundedCents: 0,
      taxBreakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: vat }],
      rulesSnapshot: {
        tax: {
          place: { countryCode: "IT" },
          zone: { key: "it" },
          supplyKind: "PHYSICAL",
          treatment: { reverseCharge: false, zeroRatedReason: null },
        },
        pricing: { customerGroupKey: "retail" },
      },
    },
  });
}

async function setSetting(key: string, value: string, group = "commerce") {
  await prisma.setting.create({ data: { key, group, label: key, type: "SELECT", value } });
}

/** An operator whose role expands to `orders.report`, as the schedule API requires. */
async function operator() {
  const role = await prisma.role.create({
    data: {
      key: `cal-${Math.random().toString(36).slice(2)}`,
      name: "calendar-operator",
      level: 50,
      sortOrder: 500,
      capabilities: { create: [{ capability: "orders:manage" }] },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `cal-${Math.random().toString(36).slice(2)}@x.com`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return user;
}

describe("one instance calendar (T62.2)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
    // The locale config is Redis-cached and the truncation does not reach it.
    await bustLocaleConfigCache();
  });

  async function adminCookie(): Promise<string> {
    const user = await operator();
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }

  it("AC 1 — the dashboard's grouping and the report API name the same Persian month at the boundary", async () => {
    await setSetting("reports_timezone", "Asia/Tehran");
    await setSetting("instance_calendar", "persian");
    await makeOrder("b1", "2026-03-25T09:00:00.000Z");

    // The dashboard widget's exact call shape: no `period` argument. Before
    // T62.2 this pinned UTC-Gregorian and would have answered 2026-03.
    const widgetPath = await taxReport({
      from: new Date("2026-03-21T00:00:00.000Z"),
      to: new Date("2026-04-20T00:00:00.000Z"),
      granularity: "month",
      organizationId: ROOT_ORGANIZATION_ID,
    });
    expect(widgetPath.groups.map((g) => g.period)).toEqual(["1405-01"]);

    const cookie = await adminCookie();
    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-03-21&to=2026-04-20&granularity=month",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.calendar).toBe("persian");
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["1405-01"]);

    // The same window, named identically by both surfaces — AC 1's sentence.
    expect(body.rows[0].period).toBe(widgetPath.groups[0]?.period);
  });

  it("AC 4 — an unconfigured instance is unchanged: UTC, Gregorian, same figures as before the setting existed", async () => {
    await makeOrder("u1", "2026-03-25T09:00:00.000Z");

    // No settings rows at all — the widget path answers exactly what the old
    // UTC_GREGORIAN default answered, figure for figure.
    const widgetPath = await taxReport({
      from: new Date("2026-03-01T00:00:00.000Z"),
      to: new Date("2026-03-31T00:00:00.000Z"),
      granularity: "month",
      organizationId: ROOT_ORGANIZATION_ID,
    });
    expect(widgetPath.groups.map((g) => g.period)).toEqual(["2026-03"]);
    expect(widgetPath.groups[0]).toMatchObject({ netMinor: 10000, taxMinor: 2200 });

    const cookie = await adminCookie();
    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-03-01&to=2026-03-31&granularity=month",
      headers: { cookie },
    });
    const body = res.json();
    expect(body).toMatchObject({ timeZone: "UTC", calendar: "gregory" });
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);
  });

  it("exit criterion 4 — language is NOT calendar: a Persian default locale moves no figure", async () => {
    // The instance's admins read Persian; its books do not change calendar.
    await setSetting("i18n_default_locale", "fa", "locales");
    await bustLocaleConfigCache();
    await makeOrder("l1", "2026-03-25T09:00:00.000Z");

    expect(await getInstanceCalendar()).toBe("gregory");

    const cookie = await adminCookie();
    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-03-01&to=2026-03-31&granularity=month",
      headers: { cookie },
    });
    const body = res.json();
    expect(body.calendar).toBe("gregory");
    // The boundary date is the proof: under a locale-derived calendar this
    // would read 1405-01.
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);
  });

  it("AC 5 — a monthly schedule on a Persian instance states its next run on the Persian month boundary", async () => {
    await setSetting("reports_timezone", "Asia/Tehran");
    await setSetting("instance_calendar", "persian");
    const user = await operator();

    const schedule = await createReportSchedule(
      {
        name: "Monthly VAT",
        reportKey: "tax.vat_by_period",
        filters: {},
        granularity: null,
        calendar: null, // follow the instance — the chain's common case
        rangeDays: null,
        cadence: "MONTHLY",
        sendAtMinute: 7 * 60,
        dayOfWeek: null,
        dayOfMonth: 1,
        format: "CSV",
        anomalyRule: null,
        recipientIds: [user.id],
      },
      {
        id: user.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants: await resolvePermissions(user.id),
      },
      new Date("2026-03-10T00:00:00.000Z"),
    );
    // "The 1st of the month" is Farvardin 1: 21 March 2026, 07:00 Tehran.
    expect(schedule.nextRunAt.toISOString()).toBe("2026-03-21T03:30:00.000Z");
  });

  it("a schedule's own calendar override outranks the instance's, exactly as a run's does", async () => {
    // Gregorian instance, Persian schedule — the per-schedule column is the
    // sanctioned way one standing report differs from the instance.
    const user = await operator();

    const schedule = await createReportSchedule(
      {
        name: "Persian monthly",
        reportKey: "tax.vat_by_period",
        filters: {},
        granularity: null,
        calendar: "persian",
        rangeDays: null,
        cadence: "MONTHLY",
        sendAtMinute: 7 * 60,
        dayOfWeek: null,
        dayOfMonth: 1,
        format: "CSV",
        anomalyRule: null,
        recipientIds: [user.id],
      },
      {
        id: user.id,
        organizationId: ROOT_ORGANIZATION_ID,
        grants: await resolvePermissions(user.id),
      },
      new Date("2026-03-10T00:00:00.000Z"),
    );
    // Farvardin 1 at 07:00 UTC (no zone row: the reporting zone is UTC).
    expect(schedule.nextRunAt.toISOString()).toBe("2026-03-21T07:00:00.000Z");
  });

  /**
   * The input direction (T62.3): a civil date plus a calendar, accepted where
   * dates are accepted. Everything here declares its calendar per request —
   * none of it depends on `instance_calendar`, because what a request STRING
   * means may not follow ambient state.
   */
  describe("civil-date input (T62.3)", () => {
    it("AC 5 — the same window asked in Persian and in Gregorian answers identical figures from ONE cache entry", async () => {
      await setSetting("reports_timezone", "Asia/Tehran");
      await setSetting("instance_calendar", "persian");
      await makeOrder("w1", "2026-03-25T09:00:00.000Z");
      const cookie = await adminCookie();

      const gregorian = await app.inject({
        method: "GET",
        url: "/admin/reports/tax.vat_by_period?from=2026-03-21&to=2026-04-20&granularity=month",
        headers: { cookie },
      });
      expect(gregorian.statusCode).toBe(200);

      const persian = await app.inject({
        method: "GET",
        url:
          "/admin/reports/tax.vat_by_period" +
          "?from=1405-01-01&to=1405-01-31&windowCalendar=persian&granularity=month",
        headers: { cookie },
      });
      expect(persian.statusCode).toBe(200);

      const a = gregorian.json();
      const b = persian.json();
      // Identical figures — the acceptance criterion's sentence…
      expect(b.rows).toEqual(a.rows);
      expect(b.rows.map((r: { period: string }) => r.period)).toEqual(["1405-01"]);
      // …and identical because the Persian spelling was canonicalised into the
      // SAME window and served from the first run's cache entry, not because
      // two computations happened to agree.
      expect(b.window).toEqual(a.window);
      expect(a.cache.cached).toBe(false);
      expect(b.cache.cached).toBe(true);
    });

    it("a day that does not exist in the declared calendar is a 400 naming the parameter", async () => {
      const cookie = await adminCookie();
      // 30 Esfand 1404: 1404 is a common Persian year.
      const res = await app.inject({
        method: "GET",
        url: "/admin/reports/tax.vat_by_period?from=1404-12-30&windowCalendar=persian",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
      const text = JSON.stringify(res.json());
      expect(text).toContain("from");
      expect(text).toContain("persian");
    });

    it("an unknown windowCalendar never reaches the engine — the schema's enum refuses it", async () => {
      const cookie = await adminCookie();
      const res = await app.inject({
        method: "GET",
        url: "/admin/reports/tax.vat_by_period?from=2026-03-21&windowCalendar=julian",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
    });

    it("the transactions grid bounds a Persian day range at Tehran midnight (the wired list surface)", async () => {
      await setSetting("reports_timezone", "Asia/Tehran");
      // Deliberately NO `instance_calendar` row: the request declares its own
      // calendar, and the input contract owes nothing to the instance's choice.
      // 1 Farvardin 1405 begins at 2026-03-20T20:30Z (Tehran midnight). The
      // included row sits INSIDE the Persian day but BEFORE UTC midnight, so a
      // UTC-day implementation excludes it and fails here; the excluded row is
      // 29 Esfand 1404, which a rolled or off-by-one conversion would admit.
      const inside = await prisma.paymentTransaction.create({
        data: {
          providerKey: "bank_transfer",
          direction: "OUT",
          amountMinor: 11100,
          currencyCode: "EUR",
          status: "CONFIRMED",
          relatedType: "order",
          relatedId: "t-in",
          // 01:00 Tehran on 21 March 2026 — 1 Farvardin 1405, still 20 March in UTC.
          createdAt: new Date("2026-03-20T21:30:00.000Z"),
        },
      });
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "bank_transfer",
          direction: "OUT",
          amountMinor: 22200,
          currencyCode: "EUR",
          status: "CONFIRMED",
          relatedType: "order",
          relatedId: "t-out",
          // 22:30 Tehran on 20 March 2026 — 29 Esfand 1404, the day before.
          createdAt: new Date("2026-03-20T19:00:00.000Z"),
        },
      });
      const cookie = await adminCookie();

      const res = await app.inject({
        method: "GET",
        url:
          "/admin/payments/transactions" +
          "?dateCalendar=persian&createdFrom=1405-01-01&createdTo=1405-01-02",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(1);
      expect(body.transactions.map((t: { id: string }) => t.id)).toEqual([inside.id]);
    });

    it("the grid refuses a nonexistent civil day rather than answering from a rolled one", async () => {
      const cookie = await adminCookie();
      const res = await app.inject({
        method: "GET",
        url: "/admin/payments/transactions?dateCalendar=persian&createdFrom=1404-12-30",
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
      const text = JSON.stringify(res.json());
      expect(text).toContain("createdFrom");
      expect(text).toContain("persian");
    });
  });
});
