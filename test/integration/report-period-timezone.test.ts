import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { memoryPutStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { FastifyInstance } from "fastify";

/**
 * Reports bucket periods in the shop's own timezone and calendar (#534).
 *
 * The defect: `periodKey` bucketed with `getUTCFullYear()`/`getUTCMonth()` and
 * the window was parsed at `T00:00:00Z`, so for any shop not operating in UTC
 * every month, quarter and year boundary lost or gained its final hours. The
 * tax report is the VAT report: a boundary that moves by a few hours moves
 * revenue between filing periods, and nothing fails while it does.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

/**
 * Since M43 T43.3d the CSV branch is an EXPORT: the request queues an M42
 * transfer job, runs it inline and streams the file back. That is why this
 * suite needs object storage and the whole queue set — the CSV it asserts on is
 * now built by the same builder, written to the same object store and audited
 * like every other export in the system.
 */
const objects = new Map<string, Buffer>();
const storage = {
  putStream: memoryPutStream(objects),
  getObject: (key: string) =>
    Promise.resolve({
      body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
      contentLength: objects.get(key)?.length,
    }),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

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

async function setSetting(key: string, value: string, type: "TEXT" | "SELECT" = "TEXT") {
  await prisma.setting.create({ data: { key, group: "commerce", label: key, type, value } });
}
const setTimeZone = (value: string) => setSetting("reports_timezone", value);

describe("report period bucketing honours the shop's timezone (#534)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // Reports are CACHED since M43 T43.1c, and Redis outlives the database
    // truncation — so without this a case would be served the previous one's
    // answer under the same key. The bump is the same invalidation hook a
    // backdated order uses, which is also why this is one line rather than a
    // test-only flush.
    await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  });

  async function adminCookie(): Promise<string> {
    const u = await prisma.user.create({
      data: {
        email: `a-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  it("an order at 23:30Z on the last of February belongs to March in Rome — the bug", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Europe/Rome");
    // 2026-02-28T23:30Z is 2026-03-01 00:30 in Rome.
    await makeOrder("o1", "2026-02-28T23:30:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-01-01&to=2026-12-31&granularity=month",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);
    // The response says which zone and calendar produced the figures, so a
    // reader can tell what they are holding.
    expect(body).toMatchObject({ timeZone: "Europe/Rome", calendar: "gregory" });
  });

  it("the WINDOW is bounded in the shop's zone too, not at T00:00Z", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Europe/Rome");
    // In Rome these are 1 March 00:30 and 1 April 00:30 — the first belongs in
    // a March window, the second does not. Bounded in UTC, both verdicts flip.
    await makeOrder("in", "2026-02-28T23:30:00.000Z");
    await makeOrder("out", "2026-03-31T22:30:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-03-01&to=2026-03-31&granularity=month",
      headers: { cookie },
    });
    const body = res.json();
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);
    expect(body.meta.netMinor).toBe(10000);
    expect(body.rows[0].orders).toBe(1);
  });

  it("groups the sales report the same way", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Europe/Rome");
    await makeOrder("s1", "2026-02-28T23:30:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/commerce.sales_by_period?from=2026-01-01&to=2026-12-31&granularity=month",
      headers: { cookie },
    });
    expect(res.json().rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);
  });

  it("an unset timezone reports in UTC rather than failing", async () => {
    const cookie = await adminCookie();
    await makeOrder("u1", "2026-02-28T23:30:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-01-01&to=2026-12-31&granularity=month",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.timeZone).toBe("UTC");
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["2026-02"]);
  });

  it("a mistyped timezone falls back to UTC rather than failing", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Europe/Romee");
    await makeOrder("m1", "2026-02-28T23:30:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-01-01&to=2026-12-31&granularity=month",
      headers: { cookie },
    });
    // A report an operator cannot run is worse than one in the documented
    // default zone, so a bad value is treated as unset.
    expect(res.statusCode).toBe(200);
    expect(res.json().timeZone).toBe("UTC");
  });

  it("buckets in the Persian calendar on request, which is a different sum", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Asia/Tehran");
    // Both fall inside Gregorian March 2026, but Farvardin 1405 begins on the
    // 21st — so one is Esfand 1404 and the other Farvardin 1405.
    await makeOrder("esfand", "2026-03-10T09:00:00.000Z");
    await makeOrder("farvardin", "2026-03-25T09:00:00.000Z");

    const window = "from=2026-01-01&to=2026-12-31&granularity=month";
    const gregorian = await app.inject({
      method: "GET",
      url: `/admin/reports/tax.vat_by_period?${window}`,
      headers: { cookie },
    });
    expect(gregorian.json().rows.map((r: { period: string }) => r.period)).toEqual(["2026-03"]);

    const persian = await app.inject({
      method: "GET",
      url: `/admin/reports/tax.vat_by_period?${window}&calendar=persian`,
      headers: { cookie },
    });
    const body = persian.json();
    expect(body.calendar).toBe("persian");
    expect(body.rows.map((r: { period: string }) => r.period)).toEqual(["1404-12", "1405-01"]);
    // One Gregorian group of two orders, two Persian groups of one — the same
    // money, genuinely different sums. A client could not have done this.
    expect(body.rows.map((r: { orders: number }) => r.orders)).toEqual([1, 1]);
    expect(body.meta.netMinor).toBe(gregorian.json().meta.netMinor);
  });

  it("the instance default calendar applies with no query parameter", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Asia/Tehran");
    await setSetting("instance_calendar", "persian", "SELECT");
    await makeOrder("p1", "2026-03-25T09:00:00.000Z");

    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-01-01&to=2026-12-31&granularity=month",
      headers: { cookie },
    });
    const body = res.json();
    expect(body.calendar).toBe("persian");
    expect(body.rows[0].period).toBe("1405-01");
  });

  it("an unknown calendar is refused by the schema, not silently ignored", async () => {
    const cookie = await adminCookie();
    const res = await app.inject({
      method: "GET",
      url: "/admin/reports/tax.vat_by_period?from=2026-01-01&to=2026-12-31&calendar=hebrew",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
  });

  it("the CSV reconciles against the JSON totals under a zone and a calendar", async () => {
    const cookie = await adminCookie();
    await setTimeZone("Asia/Tehran");
    await makeOrder("c1", "2026-03-10T09:00:00.000Z");
    await makeOrder("c2", "2026-03-25T09:00:00.000Z");

    const query = "from=2026-01-01&to=2026-12-31&granularity=month&calendar=persian";
    const json = await app.inject({
      method: "GET",
      url: `/admin/reports/tax.vat_by_period?${query}`,
      headers: { cookie },
    });
    const csv = await app.inject({
      method: "GET",
      url: `/admin/reports/tax.vat_by_period?${query}&format=csv`,
      headers: { cookie },
    });
    expect(csv.headers["content-type"]).toContain("text/csv");

    const lines = csv.body.trim().split("\n").slice(1);
    const columns = lines.map((line) => line.split(","));
    const netSum = columns.reduce((total, c) => total + Number(c[4]), 0);
    const taxSum = columns.reduce((total, c) => total + Number(c[5]), 0);
    expect(netSum).toBe(json.json().meta.netMinor);
    expect(taxSum).toBe(json.json().meta.taxMinor);
    // And the CSV carries the Persian periods, not Gregorian ones.
    expect(columns.map((c) => c[0])).toEqual(["1404-12", "1405-01"]);
  });
});
