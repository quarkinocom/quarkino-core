import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * The commerce report set (M43 T43.2a, T43.2b, T43.2c, T43.2d, T43.2f).
 *
 * The engine has its own file; this one is about the NUMBERS. Every case sets
 * up a fixture whose right answer is arithmetic the test itself did, so a
 * report that returned an empty result could not pass.
 *
 * The breakdown is emphatic about why these exist at all: the precedent built
 * this exact framework and shipped two reports in six years. The set is the
 * milestone.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  reportRunQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase, seedClaimWorkflowForTest } = await import("../helpers/db.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { PIECE_UNIT_KEY } = await import("../../src/services/inventory/constants.js");
const { taxReport } = await import("../../src/services/reports/tax-report.service.js");
const { getReport } = await import("../../src/services/reports/registry.js");

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

const uid = () => Math.random().toString(36).slice(2, 10);

/** The window every case uses — closed, so nothing depends on today's date. */
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  // Redis outlives the truncation; the epoch bump is the same hook a backdated
  // order uses and gives each case a clean key space.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "inventory");
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = {
    id: user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    // The grants an order-desk operator holds. Passed directly rather than
    // resolved from a role, so a case is about the REPORT rather than about
    // which system role happens to carry which capability.
    grants: ["orders.report", "inventory.report", "users.report", "users.export"],
  };
});

function report(key: string, filters: Record<string, unknown> = {}) {
  return runReport({ key, ...WINDOW, filters, refresh: "hard" }, actor);
}

// --- fixtures ---------------------------------------------------------------

async function contentType(): Promise<string> {
  const type = await prisma.contentType.create({
    data: { key: `product_${uid()}`, name: "Product", kind: "COLLECTION" },
  });
  return type.id;
}

async function product(contentTypeId: string, slug: string): Promise<string> {
  const entry = await prisma.entry.create({
    data: {
      contentTypeId,
      slug,
      title: slug,
      status: "PUBLISHED",
      data: {},
      organizationId: ROOT_ORGANIZATION_ID,
    },
  });
  return entry.id;
}

interface LineInput {
  entryId: string;
  title: string;
  quantity: number;
  unitPriceCents: number;
  netCents: number | null;
  taxCents?: number;
}

async function order(opts: {
  lines: LineInput[];
  paidAt?: string;
  cancelledAt?: string | null;
  refundedCents?: number;
  refundAt?: string;
  email?: string;
  customerGroupKey?: string;
  discountCents?: number;
  shippingCents?: number;
  currency?: string;
}) {
  const subtotal = opts.lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
  const discount = opts.discountCents ?? 0;
  const shipping = opts.shippingCents ?? 0;
  const total = subtotal - discount + shipping;
  const created = await prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: `O-${uid()}`,
      email: opts.email ?? `buyer-${uid()}@x.com`,
      stateKey: "processing",
      paidAt: new Date(opts.paidAt ?? "2026-03-10T10:00:00Z"),
      cancelledAt: opts.cancelledAt ? new Date(opts.cancelledAt) : null,
      currency: opts.currency ?? "EUR",
      subtotalCents: subtotal,
      discountCents: discount,
      shippingCents: shipping,
      totalCents: total,
      netCents: total,
      vatCents: 0,
      refundedCents: opts.refundedCents ?? 0,
      ...(opts.customerGroupKey
        ? { rulesSnapshot: { pricing: { customerGroupKey: opts.customerGroupKey } } }
        : {}),
      lines: {
        create: opts.lines.map((l) => ({
          productEntryId: l.entryId,
          title: l.title,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          netCents: l.netCents,
          taxCents: l.taxCents ?? 0,
        })),
      },
    },
  });
  if (opts.refundAt) {
    // 🔴 BOTH rows, because the real order-workflow refund writes both (#963).
    // The reports now date a refund from the ATTEMPT — the only record a
    // claim-issued refund leaves — and the event stays because the order
    // timeline still reads it. Writing only the event here would have made the
    // fixture disagree with every real refund in the system.
    await prisma.orderEvent.create({
      data: { orderId: created.id, type: "refunded", createdAt: new Date(opts.refundAt) },
    });
    await prisma.orderRefundAttempt.create({
      data: {
        orderId: created.id,
        outcome: "SUCCEEDED",
        amountMinor: opts.refundedCents ?? 0,
        currencyCode: "EUR",
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: `pi_${uid()}`,
        idempotencyKey: `refund:order:${created.id}:0:${opts.refundedCents ?? 0}`,
        claimedAt: new Date(opts.refundAt),
        answeredAt: new Date(opts.refundAt),
      },
    });
  }
  return created;
}

/**
 * An accepted (or refused) return against one order line (M55 T55.7).
 *
 * Rows are written directly rather than driven through the claim graph: this
 * file is about the NUMBERS, and the real transition path is already covered by
 * `returns-reports.test.ts`. What matters here is that `outcome` and
 * `accepted_qty` are the two columns the report reads, and a fixture that
 * cannot set them independently cannot separate AC1 from AC4.
 *
 * `raisedAt` defaults OUTSIDE the window on purpose — the report attributes a
 * return to the line it was sold on, never to when the claim was raised, and a
 * fixture that quietly agreed with both would prove neither.
 */
async function returnUnits(opts: {
  orderId: string;
  orderLineId: string;
  quantity: number;
  outcome?: "ACCEPTED" | "REJECTED" | "PENDING";
  /**
   * The units on the row, independent of the outcome.
   *
   * Settable on purpose. `accepted_qty` is a NUMBER an inspector records and
   * `outcome` is the DECISION taken about it, and they are two columns because
   * a claim can be counted and then refused. A fixture that always left the
   * quantity at zero for a refused item could not tell an implementation that
   * filters on `outcome` from one that does not — both would answer the same,
   * which is the discrimination gap this milestone has now hit three times.
   */
  acceptedQty?: number;
  raisedAt?: string;
}): Promise<void> {
  await seedClaimWorkflowForTest();
  const outcome = opts.outcome ?? "ACCEPTED";
  const claim = await prisma.claim.create({
    data: {
      claimNumber: `C-${uid()}`,
      orderId: opts.orderId,
      email: `claimant-${uid()}@x.com`,
      reasonKey: "damaged",
      stateKey: outcome === "REJECTED" ? "rejected" : "finalised",
      raisedAt: new Date(opts.raisedAt ?? "2026-08-01T10:00:00Z"),
    },
  });
  await prisma.claimItem.create({
    data: {
      claimId: claim.id,
      orderLineId: opts.orderLineId,
      requestedQty: opts.quantity,
      acceptedQty: opts.acceptedQty ?? (outcome === "ACCEPTED" ? opts.quantity : 0),
      outcome,
    },
  });
}

/** The single line of a fixture order, for a return to be raised against. */
async function lineOf(orderId: string): Promise<string> {
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
  return line.id;
}

async function productUnit(translationGroupId: string): Promise<string> {
  const uom = await prisma.unitOfMeasure.findUniqueOrThrow({ where: { key: PIECE_UNIT_KEY } });
  const unit = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId,
      unitOfMeasureId: uom.id,
      code: `U-${uid()}`,
    },
  });
  return unit.id;
}

async function movement(opts: {
  productUnitId: string;
  kind: string;
  reasonKey: string;
  quantity: number;
  occurredAt: string;
  unitCostMinor?: number;
}) {
  const [reason, location] = await Promise.all([
    prisma.stockReason.findUniqueOrThrow({ where: { key: opts.reasonKey } }),
    prisma.stockLocation.findFirstOrThrow({
      where: { organizationId: ROOT_ORGANIZATION_ID, isDefault: true },
    }),
  ]);
  await prisma.stockMovement.create({
    data: {
      productUnitId: opts.productUnitId,
      stockLocationId: location.id,
      quantity: opts.quantity,
      kind: opts.kind,
      reasonId: reason.id,
      occurredAt: new Date(opts.occurredAt),
      unitCostMinor: opts.unitCostMinor ?? null,
    },
  });
}

// --- T43.2a best sellers -----------------------------------------------------

describe("T43.2a — best sellers", () => {
  it("AC1: the two measures rank differently where they should", async () => {
    const type = await contentType();
    // A cheap high-volume item against an expensive rare one — the fixture that
    // proves the measures are genuinely independent rather than one sorted twice.
    const scarf = await product(type, "scarf");
    const coat = await product(type, "coat");
    await order({
      lines: [
        { entryId: scarf, title: "Scarf", quantity: 20, unitPriceCents: 500, netCents: 10000 },
      ],
    });
    await order({
      lines: [
        { entryId: coat, title: "Coat", quantity: 1, unitPriceCents: 90000, netCents: 90000 },
      ],
    });

    const byRevenue = await report("commerce.best_sellers", { measure: "revenue" });
    const byUnits = await report("commerce.best_sellers", { measure: "units" });
    expect(byRevenue.rows.map((r) => r.title)).toEqual(["Coat", "Scarf"]);
    expect(byUnits.rows.map((r) => r.title)).toEqual(["Scarf", "Coat"]);
    expect(byRevenue.rows[0]).toMatchObject({ rank: 1, netMinor: 90000, units: 1 });
    expect(byUnits.rows[0]).toMatchObject({ rank: 1, units: 20, netMinor: 10000 });
  });

  it("🔴 by revenue, a product's place is within its currency", async () => {
    const type = await contentType();
    const sell = async (title: string, currency: string, netCents: number) => {
      const entryId = await product(type, title.toLowerCase());
      await order({
        currency,
        lines: [{ entryId, title, quantity: 1, unitPriceCents: netCents, netCents }],
      });
    };
    // A currency with small units: every one of its amounts is the larger number.
    await sell("Rug", "IRR", 9_000_000);
    await sell("Lamp", "IRR", 8_000_000);
    await sell("Coat", "EUR", 90_000);
    await sell("Scarf", "EUR", 10_000);
    const answer = await report("commerce.best_sellers", { measure: "revenue" });
    expect(answer.rows.map((row) => row.title)).toEqual(["Coat", "Rug", "Scarf", "Lamp"]);
  });

  it("AC2/AC7/AC8/AC9: the payload names its basis — and a REFUND is not a return", async () => {
    // Changed by M55 T55.7. This case used to assert `net_of_returns` on a
    // clean window and `gross` the moment any refund appeared, with a note
    // naming M40 as pending. M40's claims landed, so the basis is now COMPUTED
    // — `net_of_returned_units`, always — and the interesting property is the
    // one the old expectation hid: a refund is money and a return is units, and
    // a refunded order with no accepted claim subtracts nothing.
    const type = await contentType();
    const bag = await product(type, "bag");
    await order({
      lines: [{ entryId: bag, title: "Bag", quantity: 1, unitPriceCents: 1000, netCents: 1000 }],
    });

    const clean = await report("commerce.best_sellers");
    expect(clean.meta.basis).toBe("net_of_returned_units");
    expect(String(clean.meta.basisNote)).not.toMatch(/M40/);
    expect(String(clean.meta.basisNote)).toMatch(/net and gross units are the same figure/);

    await order({
      lines: [{ entryId: bag, title: "Bag", quantity: 1, unitPriceCents: 1000, netCents: 1000 }],
      refundedCents: 1000,
      refundAt: "2026-03-20T10:00:00Z",
    });
    const withRefund = await report("commerce.best_sellers");
    expect(withRefund.meta.basis).toBe("net_of_returned_units");
    expect(withRefund.rows[0]).toMatchObject({ units: 2, unitsGross: 2, unitsReturned: 0 });
  });

  it("AC3: a cancelled order is excluded, per the documented rule", async () => {
    const type = await contentType();
    const belt = await product(type, "belt");
    await order({
      lines: [{ entryId: belt, title: "Belt", quantity: 3, unitPriceCents: 100, netCents: 300 }],
    });
    await order({
      lines: [{ entryId: belt, title: "Belt", quantity: 9, unitPriceCents: 100, netCents: 900 }],
      cancelledAt: "2026-03-12T10:00:00Z",
    });
    const answer = await report("commerce.best_sellers");
    expect(answer.rows[0]).toMatchObject({ units: 3, netMinor: 300 });
    expect(String(answer.meta.excludes)).toMatch(/Cancelled/);
  });

  it("AC4: each filter narrows the result", async () => {
    const type = await contentType();
    const [cheap, dear] = [await product(type, "cheap"), await product(type, "dear")];
    const taxonomy = await prisma.taxonomy.create({
      data: { key: `brand_${uid()}`, name: "Brand", contentTypeKeys: [] },
    });
    const term = await prisma.term.create({
      data: { taxonomyId: taxonomy.id, name: "House", slug: `house-${uid()}` },
    });
    await prisma.entryTerm.create({ data: { entryId: dear, termId: term.id } });

    await order({
      lines: [{ entryId: cheap, title: "Cheap", quantity: 1, unitPriceCents: 100, netCents: 100 }],
      customerGroupKey: "retail",
    });
    await order({
      lines: [
        { entryId: dear, title: "Dear", quantity: 1, unitPriceCents: 50000, netCents: 50000 },
      ],
      customerGroupKey: "trade",
    });

    expect((await report("commerce.best_sellers", { brandTermId: term.id })).rows).toHaveLength(1);
    expect(
      (await report("commerce.best_sellers", { categoryTermId: term.id })).rows[0]!.title,
    ).toBe("Dear");
    expect(
      (await report("commerce.best_sellers", { minUnitPriceMinor: 1000 })).rows.map((r) => r.title),
    ).toEqual(["Dear"]);
    expect(
      (await report("commerce.best_sellers", { maxUnitPriceMinor: 1000 })).rows.map((r) => r.title),
    ).toEqual(["Cheap"]);
    expect(
      (await report("commerce.best_sellers", { customerGroupKey: "trade" })).rows.map(
        (r) => r.title,
      ),
    ).toEqual(["Dear"]);
  });

  it("AC5: revenue comes from the line's FROZEN net, not a live price", async () => {
    const type = await contentType();
    const ring = await product(type, "ring");
    // The line was sold at 800 net against a 1000 list price. A report reading
    // the catalogue would say 1000; reading the snapshot it says 800.
    await order({
      lines: [{ entryId: ring, title: "Ring", quantity: 1, unitPriceCents: 1000, netCents: 800 }],
    });
    expect((await report("commerce.best_sellers")).rows[0]!.netMinor).toBe(800);
  });

  it("a line with no frozen net contributes units and says the revenue is short", async () => {
    const type = await contentType();
    const old = await product(type, "old");
    await order({
      lines: [{ entryId: old, title: "Old", quantity: 2, unitPriceCents: 500, netCents: null }],
    });
    const answer = await report("commerce.best_sellers");
    expect(answer.rows[0]).toMatchObject({ units: 2, netMinor: 0 });
    // Silence here would be a revenue figure quietly missing a line.
    expect(answer.meta.linesWithoutFrozenNet).toBe(1);
    expect(String(answer.meta.frozenNetNote)).toMatch(/frozen/);
  });
});

// --- T55.7 best sellers, net of returned units --------------------------------

/**
 * M55 T55.7 (#666) — the basis stopped being a disclaimer and became a figure.
 *
 * The old report said `gross` the moment a window held a refund, with a note
 * waiting on M40. M40 landed in round 2, so the units are now net of accepted
 * returned units and the name says exactly that — `net_of_returned_units`, not
 * `net_of_returns`, because nothing about VALUE is netted here (AC6).
 *
 * The cohort is D-8's (b): a returned unit is subtracted from the window the
 * unit was SOLD in, never from the window the claim was raised in. Every case
 * below raises its claim outside the window on purpose.
 */
describe("T55.7 — best sellers, net of returned units", () => {
  it("AC1/AC2: units are net, the gross figure survives beside them", async () => {
    const type = await contentType();
    const boot = await product(type, "boot");
    const sale = await order({
      lines: [{ entryId: boot, title: "Boot", quantity: 5, unitPriceCents: 200, netCents: 1000 }],
    });
    await returnUnits({ orderId: sale.id, orderLineId: await lineOf(sale.id), quantity: 2 });

    const answer = await report("commerce.best_sellers");
    expect(answer.rows[0]).toMatchObject({
      title: "Boot",
      units: 3,
      unitsGross: 5,
      unitsReturned: 2,
    });
    expect(answer.meta.basis).toBe("net_of_returned_units");
    // Revenue is untouched: the money side of a return is a credit note, and
    // this report does not pretend to know a per-product credit (AC6).
    expect(answer.rows[0]).toMatchObject({ netMinor: 1000 });
  });

  it("AC2: the RANKING is over the net figure", async () => {
    const type = await contentType();
    const churned = await product(type, "churned");
    const steady = await product(type, "steady");
    const big = await order({
      lines: [
        { entryId: churned, title: "Churned", quantity: 10, unitPriceCents: 100, netCents: 1000 },
      ],
    });
    await order({
      lines: [
        { entryId: steady, title: "Steady", quantity: 3, unitPriceCents: 100, netCents: 300 },
      ],
    });
    await returnUnits({ orderId: big.id, orderLineId: await lineOf(big.id), quantity: 9 });

    // Gross would put Churned first with ten. Net is one against three.
    const byUnits = await report("commerce.best_sellers", { measure: "units" });
    expect(byUnits.rows.map((r) => r.title)).toEqual(["Steady", "Churned"]);
    expect(byUnits.rows.map((r) => r.units)).toEqual([3, 1]);
  });

  it("AC3: a return accepted long afterwards lands on the window the unit SOLD in", async () => {
    const type = await contentType();
    const clog = await product(type, "clog");
    // Sold inside the window; the claim raised five months later, which is the
    // whole of cohort (b). Attributed by RAISED date this would subtract from
    // August and leave March overstated forever.
    const sale = await order({
      lines: [{ entryId: clog, title: "Clog", quantity: 4, unitPriceCents: 100, netCents: 400 }],
      paidAt: "2026-03-05T10:00:00Z",
    });
    await returnUnits({
      orderId: sale.id,
      orderLineId: await lineOf(sale.id),
      quantity: 1,
      raisedAt: "2026-08-20T10:00:00Z",
    });

    expect((await report("commerce.best_sellers")).rows[0]).toMatchObject({
      units: 3,
      unitsReturned: 1,
    });
  });

  it("AC3: a return against an order sold BEFORE the window leaves it alone", async () => {
    const type = await contentType();
    const sock = await product(type, "sock");
    const old = await order({
      lines: [{ entryId: sock, title: "Sock", quantity: 9, unitPriceCents: 100, netCents: 900 }],
      paidAt: "2026-01-05T10:00:00Z",
    });
    const inWindow = await order({
      lines: [{ entryId: sock, title: "Sock", quantity: 2, unitPriceCents: 100, netCents: 200 }],
    });
    await returnUnits({ orderId: old.id, orderLineId: await lineOf(old.id), quantity: 9 });

    // A product that sold well this month is not suppressed by a two-year-old
    // order coming back — that sentence is the acceptance criterion.
    const answer = await report("commerce.best_sellers");
    expect(answer.rows[0]).toMatchObject({ units: 2, unitsGross: 2, unitsReturned: 0 });
    expect(inWindow.id).not.toBe(old.id);
  });

  it("AC4: a claim raised but not accepted subtracts nothing", async () => {
    const type = await contentType();
    const glove = await product(type, "glove");
    const sale = await order({
      lines: [{ entryId: glove, title: "Glove", quantity: 6, unitPriceCents: 100, netCents: 600 }],
    });
    const line = await lineOf(sale.id);
    // Both non-accepted rows carry a NON-ZERO `accepted_qty` — an inspector
    // counted the goods, and the decision then went the other way or has not
    // been taken. That is what makes `outcome = 'ACCEPTED'` load-bearing here:
    // without the filter this line would net to zero instead of five.
    await returnUnits({
      orderId: sale.id,
      orderLineId: line,
      quantity: 2,
      outcome: "REJECTED",
      acceptedQty: 2,
    });
    await returnUnits({
      orderId: sale.id,
      orderLineId: line,
      quantity: 3,
      outcome: "PENDING",
      acceptedQty: 3,
    });
    await returnUnits({ orderId: sale.id, orderLineId: line, quantity: 1 });

    // Six sold, one accepted back. The rejected two and the undecided three are
    // not returned units — the same `outcome = 'ACCEPTED'` definition
    // `returns_by_product` uses, so the two reports cannot disagree.
    expect((await report("commerce.best_sellers")).rows[0]).toMatchObject({
      units: 5,
      unitsGross: 6,
      unitsReturned: 1,
    });
  });

  it("AC9: a product whose entire run came back is listed at zero, not dropped", async () => {
    const type = await contentType();
    const kilt = await product(type, "kilt");
    const sale = await order({
      lines: [{ entryId: kilt, title: "Kilt", quantity: 3, unitPriceCents: 100, netCents: 300 }],
    });
    await returnUnits({ orderId: sale.id, orderLineId: await lineOf(sale.id), quantity: 3 });

    const answer = await report("commerce.best_sellers", { measure: "units" });
    expect(answer.rows.map((r) => r.title)).toEqual(["Kilt"]);
    expect(answer.rows[0]).toMatchObject({ units: 0, unitsGross: 3, unitsReturned: 3 });
  });

  it("AC5: the payload says when the net was taken, and that it keeps falling", async () => {
    const type = await contentType();
    const hat = await product(type, "hat");
    const sale = await order({
      lines: [{ entryId: hat, title: "Hat", quantity: 2, unitPriceCents: 100, netCents: 200 }],
    });
    await returnUnits({ orderId: sale.id, orderLineId: await lineOf(sale.id), quantity: 1 });

    const answer = await report("commerce.best_sellers");
    expect(typeof answer.meta.netAsOf).toBe("string");
    expect(new Date(String(answer.meta.netAsOf)).getTime()).not.toBeNaN();
    // The disclosure, not a mood: the same closed window asked again next month
    // gives a smaller number, and a reader who does not know that will read the
    // difference as a data fault.
    expect(String(answer.meta.basisNote)).toMatch(/keeps falling/);
    expect(String(answer.meta.basisNote)).toMatch(/sold on/);
  });

  it("AC6: no per-product value is derived from a claim", async () => {
    const type = await contentType();
    const vest = await product(type, "vest");
    const sale = await order({
      lines: [{ entryId: vest, title: "Vest", quantity: 2, unitPriceCents: 5000, netCents: 10000 }],
    });
    await returnUnits({ orderId: sale.id, orderLineId: await lineOf(sale.id), quantity: 1 });

    // `ClaimItem.lineGrossMinor` is what the claim ASKED for, and T43.2e AC2
    // already ruled it out as a credited value — credit comes from the credit
    // NOTES. So there must be no money column here that a claim could have
    // produced, and the absence is asserted rather than assumed.
    const answer = await report("commerce.best_sellers");
    const moneyish = /credit|refund|returnedminor|returnedvalue|returnedcents/i;
    const definition = getReport("commerce.best_sellers");
    expect(definition?.columns.map((c) => c.key).filter((k) => moneyish.test(k))).toEqual([]);
    expect(Object.keys(answer.rows[0] ?? {}).filter((k) => moneyish.test(k))).toEqual([]);
    // …and the revenue figure is the one the order lines froze, untouched by
    // the unit coming back.
    expect(answer.rows[0]).toMatchObject({ netMinor: 10000, units: 1 });
  });

  it("AC8: a window with no returns reports exactly what it did before", async () => {
    const type = await contentType();
    const scarf = await product(type, "scarf");
    const coat = await product(type, "coat");
    await order({
      lines: [
        { entryId: scarf, title: "Scarf", quantity: 20, unitPriceCents: 500, netCents: 10000 },
      ],
    });
    await order({
      lines: [
        { entryId: coat, title: "Coat", quantity: 1, unitPriceCents: 90000, netCents: 90000 },
      ],
    });

    // The T43.2a AC1 fixture, verbatim, with its original numbers.
    const byRevenue = await report("commerce.best_sellers", { measure: "revenue" });
    const byUnits = await report("commerce.best_sellers", { measure: "units" });
    expect(byRevenue.rows.map((r) => r.title)).toEqual(["Coat", "Scarf"]);
    expect(byUnits.rows.map((r) => r.title)).toEqual(["Scarf", "Coat"]);
    expect(byRevenue.rows[0]).toMatchObject({ rank: 1, netMinor: 90000, units: 1 });
    expect(byUnits.rows[0]).toMatchObject({ rank: 1, units: 20, netMinor: 10000 });
    // Net equals gross everywhere, which is what "no change for a shop with no
    // returns" means as an assertion rather than as a claim.
    for (const row of byUnits.rows) expect(row.units).toBe(row.unitsGross);
  });
});

// --- T43.2b unsold stock -----------------------------------------------------

describe("T43.2b — unsold and slow-moving stock", () => {
  it("AC1: a piece never sold reports days in stock from its stock-in movement", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await movement({
      productUnitId: unit,
      kind: "stock_in",
      reasonKey: "delivery",
      quantity: 1,
      occurredAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
      unitCostMinor: 2500,
    });
    const row = (await report("catalog.unsold_stock")).rows.find((r) => r.productUnitId === unit)!;
    expect(row.daysInStock).toBe(40);
    expect(row.acquisitionValueMinor).toBe(2500);
  });

  it("AC2: a unit with no movement is UNKNOWN, not measured from createdAt", async () => {
    const unit = await productUnit(`g-${uid()}`);
    const answer = await report("catalog.unsold_stock");
    const row = answer.rows.find((r) => r.productUnitId === unit)!;
    // The honesty rule: do not derive a number from a proxy and present it as
    // measured. `created_at` is right there and is not the answer.
    expect(row.daysInStock).toBe(null);
    expect(row.inStockSince).toBe(null);
    expect(answer.meta.unitsWithUnknownAge).toBe(1);
  });

  it("AC3: a returned and restocked piece restarts its clock, and the rule is stated", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await movement({
      productUnitId: unit,
      kind: "stock_in",
      reasonKey: "delivery",
      quantity: 1,
      occurredAt: new Date(Date.now() - 400 * 86_400_000).toISOString(),
    });
    await movement({
      productUnitId: unit,
      kind: "returned_in",
      reasonKey: "customer_return",
      quantity: 1,
      occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    });
    const answer = await report("catalog.unsold_stock");
    const row = answer.rows.find((r) => r.productUnitId === unit)!;
    // Three days, not four hundred: it is capital tied up again from the day it
    // came back, and dating it from the original arrival would report a
    // three-day-old return as dead stock.
    expect(row.daysInStock).toBe(3);
    expect(String(answer.meta.clockRule)).toMatch(/returned_in/);
  });

  it("AC4: an unrecorded acquisition value is blank, never zero", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await movement({
      productUnitId: unit,
      kind: "stock_in",
      reasonKey: "delivery",
      quantity: 1,
      occurredAt: "2026-01-01T00:00:00Z",
    });
    const answer = await report("catalog.unsold_stock");
    const row = answer.rows.find((r) => r.productUnitId === unit)!;
    // A zero would total as if the goods were free.
    expect(row.acquisitionValueMinor).toBe(null);
    expect(answer.meta.acquisitionValueTotalMinor).toBe(0);
  });

  it("AC5: each slow-moving band filters correctly, and a sold piece drops out", async () => {
    const fresh = await productUnit(`g-${uid()}`);
    const stale = await productUnit(`g-${uid()}`);
    const sold = await productUnit(`g-${uid()}`);
    for (const [unit, days] of [
      [fresh, 5],
      [stale, 200],
      [sold, 100],
    ] as const) {
      await movement({
        productUnitId: unit,
        kind: "stock_in",
        reasonKey: "delivery",
        quantity: 1,
        occurredAt: new Date(Date.now() - days * 86_400_000).toISOString(),
      });
    }
    await movement({
      productUnitId: sold,
      kind: "sold_out",
      reasonKey: "sale",
      quantity: -1,
      occurredAt: "2026-03-15T10:00:00Z",
    });

    const slow = await report("catalog.unsold_stock", { minDaysInStock: 100 });
    expect(slow.rows.map((r) => r.productUnitId)).toEqual([stale]);
    const recent = await report("catalog.unsold_stock", { maxDaysInStock: 10 });
    expect(recent.rows.map((r) => r.productUnitId)).toEqual([fresh]);
    // The piece that sold inside the window is not unsold stock.
    const all = await report("catalog.unsold_stock");
    expect(all.rows.map((r) => r.productUnitId)).not.toContain(sold);
  });
});

// --- T43.2d unmet demand -----------------------------------------------------

describe("T43.2d — unmet demand", () => {
  async function hold(
    productUnitId: string,
    status: "RELEASED" | "CONSUMED",
    expiresAt: string,
    releasedAt: string,
  ) {
    const type = await contentType();
    const entryId = await product(type, `held-${uid()}`);
    await prisma.reservation.create({
      data: {
        productEntryId: entryId,
        productUnitId,
        status,
        expiresAt: new Date(expiresAt),
        releasedAt: new Date(releasedAt),
      },
    });
  }

  it("AC1: an expired hold counts; one released early or converted does not", async () => {
    const unit = await productUnit(`g-${uid()}`);
    // Released AT OR AFTER expiry — the sweep's own signature.
    await hold(unit, "RELEASED", "2026-03-10T00:00:00Z", "2026-03-10T00:05:00Z");
    // Released BEFORE expiry — somebody gave it up. Not evidence of scarcity.
    await hold(unit, "RELEASED", "2026-03-20T00:00:00Z", "2026-03-19T00:00:00Z");
    // Consumed — it became a sale.
    await hold(unit, "CONSUMED", "2026-03-25T00:00:00Z", "2026-03-24T00:00:00Z");

    const row = (await report("catalog.unmet_demand")).rows.find((r) => r.productUnitId === unit)!;
    expect(row).toMatchObject({ expiredHolds: 1, releasedHolds: 1, convertedHolds: 1 });
  });

  it("AC2: waitlist joins count, with the fulfilled ones distinguishable", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await prisma.stockWaitlistEntry.createMany({
      data: [
        {
          productUnitId: unit,
          email: `a-${uid()}@x.com`,
          unsubscribeToken: uid(),
          createdAt: new Date("2026-03-05T00:00:00Z"),
        },
        {
          productUnitId: unit,
          email: `b-${uid()}@x.com`,
          unsubscribeToken: uid(),
          createdAt: new Date("2026-03-06T00:00:00Z"),
          notifiedAt: new Date("2026-03-08T00:00:00Z"),
          purchasedAt: new Date("2026-03-09T00:00:00Z"),
        },
      ],
    });
    const row = (await report("catalog.unmet_demand")).rows.find((r) => r.productUnitId === unit)!;
    expect(row).toMatchObject({ waitlistJoins: 2, waitlistNotified: 1, waitlistPurchased: 1 });
  });

  it("AC3: the two signals are reported separately, never summed", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await hold(unit, "RELEASED", "2026-03-10T00:00:00Z", "2026-03-10T00:05:00Z");
    await prisma.stockWaitlistEntry.create({
      data: {
        productUnitId: unit,
        email: `c-${uid()}@x.com`,
        unsubscribeToken: uid(),
        createdAt: new Date("2026-03-05T00:00:00Z"),
      },
    });
    const answer = await report("catalog.unmet_demand");
    const row = answer.rows.find((r) => r.productUnitId === unit)!;
    // One figure of "2" would mean neither of the two things it summed.
    expect(row.expiredHolds).toBe(1);
    expect(row.waitlistJoins).toBe(1);
    expect(String(answer.meta.signalNote)).toMatch(/never summed/);
    // And the report says outright what the data cannot tell you.
    expect(String(answer.meta.whyNote)).toMatch(/does not record WHY/);
  });

  it("AC4: the series shows demand over time, gap-free at the declared granularity", async () => {
    const unit = await productUnit(`g-${uid()}`);
    await hold(unit, "RELEASED", "2026-03-05T00:00:00Z", "2026-03-05T00:05:00Z");
    const answer = await runReport(
      { key: "catalog.unmet_demand", ...WINDOW, granularity: "day", refresh: "hard" },
      actor,
    );
    const expired = answer.series.find((s) => s.key === "expired_holds")!;
    expect(expired.points).toHaveLength(31);
    expect(expired.points.find((p) => p.t === "2026-03-05")!.v).toBe(1);
    // A bucket with no data is zero, not absent — otherwise a chart draws a
    // straight line across the gap and reads as "steady".
    expect(expired.points.find((p) => p.t === "2026-03-06")!.v).toBe(0);
  });
});

// --- T43.2c customer value ---------------------------------------------------

describe("T43.2c — customer value", () => {
  it("AC1/AC2: counts, totals, averages and first/last dates, attributed by email", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    const email = `repeat-${uid()}@x.com`;
    await order({
      email,
      paidAt: "2026-03-02T10:00:00Z",
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 1000, netCents: 1000 }],
    });
    await order({
      email,
      paidAt: "2026-03-20T10:00:00Z",
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 3000, netCents: 3000 }],
    });

    const answer = await report("people.customer_value");
    const row = answer.rows.find((r) => r.email === email)!;
    expect(row).toMatchObject({ orders: 2, totalMinor: 4000, averageMinor: 2000 });
    expect(String(row.firstOrderAt)).toMatch(/^2026-03-02/);
    expect(String(row.lastOrderAt)).toMatch(/^2026-03-20/);
    // The attribution rule is a privacy decision as much as a numeric one, so
    // it is in the payload rather than only in a comment.
    expect(String(answer.meta.attribution)).toMatch(/EMAIL/);
  });

  it("🔴 the order is a place within a currency", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    const buy = (email: string, currency: string, netCents: number) =>
      order({
        email,
        currency,
        lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: netCents, netCents }],
      });
    await buy("rial-1@x.com", "IRR", 9_000_000);
    await buy("rial-2@x.com", "IRR", 8_000_000);
    await buy("euro-1@x.com", "EUR", 90_000);
    const answer = await report("people.customer_value");
    expect(answer.rows.map((row) => row.email)).toEqual([
      "euro-1@x.com",
      "rial-1@x.com",
      "rial-2@x.com",
    ]);
  });

  it("AC3: an operator without users.export gets the aggregate and not the identity", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    await order({
      email: `who-${uid()}@x.com`,
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 2500, netCents: 2500 }],
    });

    const withNames = await report("people.customer_value");
    expect(withNames.rows[0]!.email).toBeTruthy();

    actor = { ...actor, grants: ["orders.report", "users.report"] };
    const without = await report("people.customer_value");
    expect(without.rows[0]!.email).toBeUndefined();
    expect(without.rows[0]!.userId).toBeUndefined();
    // Every figure is still exact — the report degrades in identity, not in
    // arithmetic.
    expect(without.rows[0]!.totalMinor).toBe(2500);
    expect(without.columns.map((c) => c.key)).not.toContain("email");
    expect(String(without.meta.personalColumnsNote)).toMatch(/users.export/);
  });

  it("AC4: the aggregate is one query, not one per customer", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    for (let i = 0; i < 6; i += 1) {
      await order({
        email: `c${i}-${uid()}@x.com`,
        lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 100, netCents: 100 }],
      });
    }
    // Counting the delegate call rather than timing it: a timing assertion
    // passes on a fast machine with an N+1 still in it.
    const raw = vi.spyOn(prisma, "$queryRaw");
    const find = vi.spyOn(prisma.order, "findMany");
    try {
      const answer = await report("people.customer_value");
      expect(answer.rows).toHaveLength(6);
      expect(raw.mock.calls.length).toBe(1);
      expect(find.mock.calls.length).toBe(0);
    } finally {
      raw.mockRestore();
      find.mockRestore();
    }
  });

  it("the value band narrows on total spend", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    const small = `small-${uid()}@x.com`;
    const big = `big-${uid()}@x.com`;
    await order({
      email: small,
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 100, netCents: 100 }],
    });
    await order({
      email: big,
      lines: [
        { entryId: item, title: "Item", quantity: 1, unitPriceCents: 90000, netCents: 90000 },
      ],
    });
    const rich = await report("people.customer_value", { minTotalMinor: 1000 });
    expect(rich.rows.map((r) => r.email)).toEqual([big]);
  });
});

// --- T43.2f revenue over time ------------------------------------------------

describe("T43.2f — revenue over time", () => {
  it("AC1: buckets correctly at each granularity, across a month boundary", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    for (const paidAt of ["2026-03-02T10:00:00Z", "2026-03-31T23:00:00Z"]) {
      await order({
        paidAt,
        lines: [
          { entryId: item, title: "Item", quantity: 1, unitPriceCents: 1000, netCents: 1000 },
        ],
      });
    }
    const byDay = await runReport(
      { key: "commerce.revenue_over_time", ...WINDOW, granularity: "day", refresh: "hard" },
      actor,
    );
    expect(byDay.rows.map((r) => r.period)).toEqual(["2026-03-02", "2026-03-31"]);
    const byMonth = await report("commerce.revenue_over_time");
    expect(byMonth.rows).toHaveLength(1);
    expect(byMonth.rows[0]).toMatchObject({ period: "2026-03", orders: 2 });
  });

  it("AC2: gross minus discounts minus refunds equals net, to the cent, in every bucket", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    await order({
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 10000, netCents: 8000 }],
      discountCents: 1500,
      shippingCents: 500,
      refundedCents: 2000,
      refundAt: "2026-03-22T10:00:00Z",
    });
    const answer = await report("commerce.revenue_over_time");
    for (const row of answer.rows) {
      expect(row.netMinor).toBe(
        (row.grossMinor as number) -
          (row.couponDiscountMinor as number) -
          (row.discretionaryDiscountMinor as number) -
          (row.refundedMinor as number),
      );
    }
    const row = answer.rows[0]!;
    // gross = subtotal + shipping = 10500; charged = gross − discount = 9000,
    // which is the identity checkout computes.
    expect(row).toMatchObject({
      grossMinor: 10500,
      couponDiscountMinor: 1500,
      chargedMinor: 9000,
      refundedMinor: 2000,
      netMinor: 7000,
    });
  });

  it("🔴 two currencies: the chart is the default's, and no figure adds them", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    const sell = (currency: string, netCents: number, refundedCents = 0) =>
      order({
        currency,
        refundedCents,
        lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: netCents, netCents }],
      });
    await sell("IRR", 9_000_000, 500_000);
    await sell("EUR", 10_000, 300);
    await sell("EUR", 20_000);

    const revenue = await report("commerce.revenue_over_time");
    expect(revenue.meta).toMatchObject({
      seriesCurrency: "EUR",
      windowGrossMinor: 30_000,
      undatedRefundedMinor: null,
    });
    expect(revenue.totalsByCurrency).toEqual([
      expect.objectContaining({
        currency: "EUR",
        grossMinor: 30_000,
        orders: 2,
        undatedRefundedMinor: 300,
      }),
      expect.objectContaining({
        currency: "IRR",
        grossMinor: 9_000_000,
        orders: 1,
        undatedRefundedMinor: 500_000,
      }),
    ]);
    for (const key of ["tax.vat_by_period", "commerce.sales_by_period"]) {
      const { meta, totalsByCurrency } = await report(key);
      expect(meta, key).toMatchObject({ currency: null, netMinor: null, grossMinor: null });
      expect(totalsByCurrency, key).toEqual([
        expect.objectContaining({ currency: "EUR", grossMinor: 30_000 }),
        expect.objectContaining({ currency: "IRR", grossMinor: 9_000_000 }),
      ]);
    }
  });

  it("AC3: the totals reconcile with the tax report for the same window", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    await order({
      lines: [
        { entryId: item, title: "Item", quantity: 1, unitPriceCents: 12000, netCents: 12000 },
      ],
      discountCents: 2000,
      refundedCents: 500,
      refundAt: "2026-03-28T10:00:00Z",
    });
    const revenue = await report("commerce.revenue_over_time");
    const tax = await taxReport({
      from: new Date("2026-03-01T00:00:00Z"),
      to: new Date("2026-03-31T23:59:59.999Z"),
      granularity: "month",
      organizationId: ROOT_ORGANIZATION_ID,
    });
    const charged = revenue.rows.reduce((sum, r) => sum + (r.chargedMinor as number), 0);
    const refunded = revenue.rows.reduce((sum, r) => sum + (r.refundedMinor as number), 0);
    // What the tax report calls gross is what the customer was CHARGED; this
    // report decomposes it further, and the two must still meet.
    expect(charged).toBe(tax.totals.grossMinor);
    expect(refunded).toBe(tax.totals.refundedMinor);
  });

  it("AC4: the discretionary component is an explicit zero until M39 T39.3a", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    await order({
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 1000, netCents: 1000 }],
      discountCents: 200,
    });
    const answer = await report("commerce.revenue_over_time");
    // Not folded into the coupon figure. A zero that means "none recorded", and
    // the payload says which.
    expect(answer.rows[0]!.discretionaryDiscountMinor).toBe(0);
    expect(answer.rows[0]!.couponDiscountMinor).toBe(200);
    expect(String(answer.meta.discretionaryDiscountNote)).toMatch(/M39 T39.3a/);
  });

  it("AC5: the series is gap-free and uses the shared bucketing helper", async () => {
    const type = await contentType();
    const item = await product(type, "item");
    await order({
      paidAt: "2026-03-04T10:00:00Z",
      lines: [{ entryId: item, title: "Item", quantity: 1, unitPriceCents: 5000, netCents: 5000 }],
    });
    const answer = await runReport(
      { key: "commerce.revenue_over_time", ...WINDOW, granularity: "day", refresh: "hard" },
      actor,
    );
    const net = answer.series.find((s) => s.key === "net")!;
    expect(net.points).toHaveLength(31);
    expect(net.minorUnits).toBe(true);
    expect(net.currency).toBe("EUR");
    expect(net.points.find((p) => p.t === "2026-03-04")!.v).toBe(5000);
    expect(net.points.find((p) => p.t === "2026-03-05")!.v).toBe(0);
  });
});
