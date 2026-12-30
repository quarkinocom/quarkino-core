import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import { collectStream } from "../helpers/storage.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { FastifyInstance } from "fastify";

/**
 * M29 T29.19 — the admin tax & sales reports. Proves the numbers are summed from
 * order SNAPSHOTS (no TaxRate rows exist, yet the taxed figures still report),
 * reverse-charge / export sales sit in their own tax-0 buckets, the CSV matches
 * the JSON, an empty period is well-formed, and the rows carry no PII (AC9).
 *
 * Since M43 T43.3d the CSV branch is an EXPORT: it queues an M42 transfer job,
 * runs it, and returns the generated file — which is why this suite now needs
 * object storage and the whole queue set rather than one email queue. That
 * dependency is the point of the change, not an accident of it: a report file
 * now goes through the same builder, the same object write and the same audit
 * as every other export in the system.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });

const objects = new Map<string, Buffer>();
const storage = {
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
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

interface OrderSpec {
  number: string;
  paidAt: string;
  net: number;
  vat: number;
  total: number;
  currency?: string;
  country?: string;
  reverseCharge?: boolean;
  zeroRatedReason?: string | null;
  supplyKind?: string;
  group?: string | null;
  components?: { key: string; label: string; percent: number; amountMinor: number }[];
  refundedCents?: number;
  refundAt?: string;
}

async function makeOrder(spec: OrderSpec) {
  const order = await prisma.order.create({
    data: {
      orderNumber: spec.number,
      email: "buyer@x.com",
      currency: spec.currency ?? "EUR",
      subtotalCents: spec.net,
      totalCents: spec.total,
      netCents: spec.net,
      vatCents: spec.vat,
      paidAt: new Date(spec.paidAt),
      refundedCents: spec.refundedCents ?? 0,
      taxBreakdown: spec.components ?? [
        { key: "vat", label: "VAT", percent: 22, amountMinor: spec.vat },
      ],
      rulesSnapshot: {
        tax: {
          place: { countryCode: spec.country ?? "IT" },
          zone: { key: (spec.country ?? "IT").toLowerCase() },
          supplyKind: spec.supplyKind ?? "PHYSICAL",
          treatment: {
            reverseCharge: spec.reverseCharge ?? false,
            zeroRatedReason: spec.zeroRatedReason ?? null,
          },
        },
        pricing: { customerGroupKey: spec.group ?? "retail" },
      },
    },
  });
  if (spec.refundAt) {
    // 🔴 Both rows, because a real order-workflow refund writes both (#963).
    // The reports date a refund from the ATTEMPT — the record BOTH refund paths
    // leave — and the event stays because the order timeline reads it.
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "refunded", createdAt: new Date(spec.refundAt) },
    });
    await prisma.orderRefundAttempt.create({
      data: {
        orderId: order.id,
        outcome: "SUCCEEDED",
        amountMinor: spec.refundedCents ?? 0,
        currencyCode: spec.currency ?? "EUR",
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: `pi_${spec.number}`,
        idempotencyKey: `refund:order:${order.id}:0:${spec.refundedCents ?? 0}`,
        claimedAt: new Date(spec.refundAt),
        answeredAt: new Date(spec.refundAt),
      },
    });
  }
  return order;
}

describe("admin tax & sales reports (T29.19)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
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

  async function adminCookie(adminRole: "SUPER_ADMIN" | "EDITOR"): Promise<string> {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  const WINDOW = "from=2026-01-01&to=2026-12-31&granularity=month";
  /**
   * The two reports are DEFINITIONS since M43 T43.1f, served by the generic
   * endpoint. The arithmetic did not move — the same pure aggregators over the
   * same frozen snapshots — so every figure asserted below is the figure the
   * bespoke routes returned. What changed is the envelope: the tax report's
   * groups arrive FLAT, one row per (group × tax component), which is exactly
   * what its CSV always emitted, and the grand totals are `meta`.
   */
  const TAX = "tax.vat_by_period";
  const SALES = "commerce.sales_by_period";

  it("sums net/tax/gross from snapshots and splits by component", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeOrder({ number: "o1", paidAt: "2026-03-05", net: 10000, vat: 2200, total: 12200 });
    await makeOrder({ number: "o2", paidAt: "2026-03-20", net: 5000, vat: 1100, total: 6100 });

    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const march = body.rows.find((r: { period: string }) => r.period === "2026-03");
    expect(march).toMatchObject({
      jurisdiction: "IT",
      bucket: "taxable",
      netMinor: 15000,
      taxMinor: 3300,
      grossMinor: 18300,
      orders: 2,
      // The component is on the row rather than nested, which is what makes the
      // rows flat and the CSV unchanged.
      component: "vat",
      componentTaxMinor: 3300,
    });
    // No TaxRate rows exist — the figures came purely from the snapshots (AC2).
    expect(await prisma.taxRate.count()).toBe(0);
    // No PII in the aggregate.
    expect(JSON.stringify(body)).not.toMatch(/buyer@x.com/);
  });

  it("keeps reverse-charge and export sales in their own tax-0 buckets", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeOrder({ number: "t", paidAt: "2026-04-01", net: 10000, vat: 2200, total: 12200 });
    await makeOrder({
      number: "rc",
      paidAt: "2026-04-02",
      net: 10000,
      vat: 0,
      total: 10000,
      country: "DE",
      reverseCharge: true,
      components: [],
    });
    await makeOrder({
      number: "ex",
      paidAt: "2026-04-03",
      net: 8000,
      vat: 0,
      total: 8000,
      country: "US",
      zeroRatedReason: "export",
      components: [],
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie },
    });
    const body = res.json();
    const byBucket = Object.fromEntries(
      body.rows.map((r: { bucket: string; taxMinor: number }) => [r.bucket, r.taxMinor]),
    );
    expect(byBucket).toMatchObject({ taxable: 2200, reverse_charge: 0, export: 0 });
  });

  it("exports a CSV whose numbers match the JSON", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeOrder({ number: "c1", paidAt: "2026-05-05", net: 10000, vat: 2200, total: 12200 });

    const csv = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}&format=csv`,
      headers: { cookie },
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.headers["content-disposition"]).toContain("attachment");
    const lines = csv.body
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n");
    // The header is the columns' LABELS now — M42's engine writes the file and
    // every export in this system carries labels (T43.3d AC2, documented).
    expect(lines[0]).toContain("Period,Jurisdiction,Bucket");
    // The FIGURES are unchanged, which is the half that had to stay true.
    // `report-export.test.ts` holds the whole row byte-identical against the
    // retired writer; this is the end-to-end corroboration.
    expect(lines[1]).toContain("2026-05,IT,taxable,EUR,10000,2200,12200");
  });

  it("the CSV came through the export engine — a transfer job, audited", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeOrder({ number: "j1", paidAt: "2026-05-06", net: 100, vat: 22, total: 122 });

    const csv = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}&format=csv`,
      headers: { cookie },
    });
    expect(csv.statusCode).toBe(200);

    // The job row is M42's, with the report namespaced so the two registries
    // cannot collide, and it is READY with the row count it wrote.
    const job = await prisma.transferJob.findFirst({
      where: { definitionKey: `report:${TAX}` },
      orderBy: { createdAt: "desc" },
    });
    expect(job).toMatchObject({ direction: "EXPORT", status: "READY", format: "CSV" });
    expect(job!.objectKey).toMatch(/^exports\//);
    // The signed-link machinery applies unchanged: a hashed token and an expiry.
    expect(job!.tokenHash).toHaveLength(64);
    expect(job!.expiresAt).not.toBeNull();
    // No personal column on the tax report, so no reason and no disclosure.
    expect(job!.includesPersonal).toBe(false);
    expect(job!.reason).toBeNull();

    const audits = await prisma.auditLog.findMany({ where: { targetId: job!.id } });
    expect(audits.map((a) => a.action).sort()).toEqual([
      "transfer.completed",
      "transfer.downloaded",
      "transfer.requested",
    ]);
  });

  it("returns a well-formed empty report for a quiet period", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rows: [], meta: { netMinor: 0, taxMinor: 0 } });
  });

  it("sales report groups per transaction currency (no conversion)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    await makeOrder({ number: "s1", paidAt: "2026-06-01", net: 10000, vat: 2200, total: 12200 });
    await makeOrder({
      number: "s2",
      paidAt: "2026-06-02",
      net: 5000,
      vat: 0,
      total: 5000,
      currency: "USD",
      group: "wholesale",
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${SALES}?${WINDOW}`,
      headers: { cookie },
    });
    const rows = res.json().rows;
    expect(rows.map((r: { currency: string }) => r.currency).sort()).toEqual(["EUR", "USD"]);
  });

  it("a mixed order is reported under each supply it was taxed as (#1316)", async () => {
    const cookie = await adminCookie("SUPER_ADMIN");
    // A €100.00 bag exported to the US and a €122.00 guide taxed in Italy.
    const order = await makeOrder({
      number: "mixed",
      paidAt: "2026-07-10",
      net: 20000,
      vat: 2200,
      total: 22200,
      country: "US",
      zeroRatedReason: "export",
    });
    const supply = (
      supplyKind: string,
      country: string,
      zeroRatedReason: string | null,
      money: { netMinor: number; taxMinor: number; grossMinor: number },
    ) => ({
      supplyKind,
      ...money,
      breakdown:
        money.taxMinor > 0
          ? [{ key: "vat", label: "VAT", percent: 22, amountMinor: money.taxMinor }]
          : [],
      tax: {
        supplyKind,
        place: { countryCode: country },
        zone: { key: country.toLowerCase() },
        treatment: { reverseCharge: false, kind: "STANDARD", zeroRatedReason },
      },
    });
    const snapshot = order.rulesSnapshot as Record<string, unknown>;
    await prisma.order.update({
      where: { id: order.id },
      data: {
        rulesSnapshot: {
          ...snapshot,
          supplies: [
            supply("PHYSICAL", "US", "export", { netMinor: 10000, taxMinor: 0, grossMinor: 10000 }),
            supply("DIGITAL", "IT", null, { netMinor: 10000, taxMinor: 2200, grossMinor: 12200 }),
          ],
        },
      },
    });

    const tax = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie },
    });
    expect(tax.statusCode).toBe(200);
    const rows = tax.json().rows as Record<string, unknown>[];
    expect(rows.find((row) => row.bucket === "export")).toMatchObject({
      jurisdiction: "US",
      netMinor: 10000,
      taxMinor: 0,
      grossMinor: 10000,
      orders: 1,
    });
    expect(rows.find((row) => row.bucket === "taxable")).toMatchObject({
      jurisdiction: "IT",
      netMinor: 10000,
      taxMinor: 2200,
      grossMinor: 12200,
      orders: 1,
      component: "vat",
      componentTaxMinor: 2200,
    });
    expect(tax.json().meta).toMatchObject({ netMinor: 20000, taxMinor: 2200, grossMinor: 22200 });

    const sales = await app.inject({
      method: "GET",
      url: `/admin/reports/${SALES}?${WINDOW}`,
      headers: { cookie },
    });
    expect(
      (sales.json().rows as { supplyKind: string; grossMinor: number }[])
        .map((row) => [row.supplyKind, row.grossMinor])
        .sort(),
    ).toEqual([
      ["DIGITAL", 12200],
      ["PHYSICAL", 10000],
    ]);
  });

  it("requires orders.report — and refuses an EDITOR as an unknown key is refused", async () => {
    const cookie = await adminCookie("EDITOR");
    const res = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie },
    });

    // \u{1F534} 404, not 403 (#998). `GET /admin/reports` lists only what the
    // caller's grants cover, so a run endpoint that says "it exists, but no"
    // hands back the withheld set one guess at a time.
    expect(res.statusCode).toBe(404);

    // Byte-identical to the refusal a key that does not exist gets — if the two
    // bodies differ, the status agreeing is decoration.
    const nowhere = await app.inject({
      method: "GET",
      url: `/admin/reports/orders.no_such_report_at_all?${WINDOW}`,
      headers: { cookie },
    });
    expect(nowhere.statusCode).toBe(404);
    expect(res.json().error.message).toBe(
      nowhere.json().error.message.replace("orders.no_such_report_at_all", TAX),
    );

    // The premise: a caller who HOLDS the permission gets the report, so the
    // 404 above is the gate answering and not a broken route.
    const allowed = await app.inject({
      method: "GET",
      url: `/admin/reports/${TAX}?${WINDOW}`,
      headers: { cookie: await adminCookie("SUPER_ADMIN") },
    });
    expect(allowed.statusCode).toBe(200);
  });
});
