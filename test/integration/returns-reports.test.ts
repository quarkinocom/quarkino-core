import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { evidenceAssetFor } from "../helpers/claim-evidence.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

/**
 * Returns and claims reporting (M43 T43.2e).
 *
 * This is the task the milestone DEFERRED rather than approximated, so the
 * suite is written against the thing that made it hard: credited value is real
 * money, and there are two dates and two grains involved in reporting it.
 *
 * Three properties every case here is built to hold:
 *
 * 1. Credited value comes from the CREDIT NOTES, never from what a claim asked
 *    for. The reconciliation case issues a second, non-claim note against the
 *    same invoice in the same window and proves the report excludes it — which
 *    a report reading `claim_items.line_gross_minor` would pass and a report
 *    summing every note in the period would fail.
 * 2. Volume counts claims RAISED; credited value counts notes ISSUED. The two
 *    halves are a FULL OUTER JOIN precisely because a claim raised in one
 *    period is usually credited in another, and the date-basis cases exercise
 *    both overhangs.
 * 3. A product with no sales in the window reports NO rate. Zero would read as
 *    "nothing comes back", which is the opposite of an empty denominator.
 *
 * ## Why there are two windows
 *
 * A `legal_documents` row is IMMUTABLE once issued (M40 T40.2c, enforced by a
 * trigger), and the claim effect stamps its note at `now` — so a credit note
 * cannot be backdated into a fixed fixture window afterwards. Cases that need a
 * REAL finalisation therefore report over a window around today; cases that
 * need a period BOUNDARY issue the note through the same single issuing point
 * with a chosen `at`. Nothing here writes a document by hand: the anchor case
 * below proves the effect's own note carries the `claim:<id>` reference the
 * report joins on, and every other note is issued by the same service.
 */

const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks(), { transactionalEmailQueue: { add: vi.fn() } });
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/** Finalising refunds through the provider before the transaction opens. */
vi.mock("../../src/services/payments/payment-provider.service.js", () => ({
  DEFAULT_PAYMENT_PROVIDER: "stripe",
  providerSupportsRefund: () => true,
  requirePaymentProvider: () => ({
    refund: () => Promise.resolve({ kind: "gateway" as const, ref: "re_test" }),
  }),
}));

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { buildApp } = await import("../../src/app.js");
const { runReport } = await import("../../src/services/reports/report.service.js");
const { invalidateReportDataset } = await import("../../src/services/reports/report-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { issueCreditNote } = await import("../../src/services/invoice/credit-note.service.js");
const { getReport } = await import("../../src/services/reports/registry.js");

/**
 * The organisation these fixtures have always been in, now said out loud.
 *
 * `Order.organizationId` defaults to `org_root`, so every claim raised here has
 * been a root-organisation claim from the start. #692 did not change which rows
 * these tests see; it made the caller state the bound instead of leaving the
 * query unbounded and calling the result the same thing.
 */
const inRootOrg = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

const { raiseClaim, decideClaimItem } =
  await import("../../src/services/order/claim/claim.service.js");
const { transitionClaim } =
  await import("../../src/services/order/claim/claim-transition.service.js");

const BY_REASON = "commerce.returns_by_reason";
const BY_PRODUCT = "commerce.returns_by_product";

/** The fixed window, for every case whose dates this file controls entirely. */
const WINDOW = { from: "2026-03-01", to: "2026-03-31" };
const IN_WINDOW = "2026-03-15T10:00:00Z";
const BEFORE_WINDOW = "2026-01-20T10:00:00Z";
const AFTER_WINDOW = "2026-04-04T10:00:00Z";

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
/** A window around today, for the cases that finalise a claim for real. */
const NOW_WINDOW = { from: day(-2), to: day(2) };

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let actor: { id: string; organizationId: string; grants: string[] };

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  // Redis outlives the truncation, so without the epoch bump a case would be
  // served the previous one's answer under the same key.
  await invalidateReportDataset(ROOT_ORGANIZATION_ID, "orders");
  vi.clearAllMocks();
  const user = await prisma.user.create({
    data: { email: `reporter-${uid()}@x.com`, role: "ADMIN" },
  });
  actor = { id: user.id, organizationId: ROOT_ORGANIZATION_ID, grants: ["orders.report"] };
});

function report(
  key: string,
  filters: Record<string, unknown> = {},
  window: { from: string; to: string } = WINDOW,
) {
  return runReport({ key, ...window, filters, refresh: "hard" }, actor);
}

// --- fixtures ---------------------------------------------------------------

async function product(slug: string): Promise<string> {
  const type = await prisma.contentType.upsert({
    where: { key: "product" },
    update: {},
    create: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      slug,
      title: slug,
      status: "PUBLISHED",
      data: {},
      organizationId: ROOT_ORGANIZATION_ID,
    },
  });
  return entry.id;
}

interface LineSpec {
  entryId: string;
  title: string;
  /** Gross; the fixture splits it 100/22 the way the seeded VAT rate does. */
  grossMinor: number;
  quantity?: number;
}

/**
 * An order complete enough to invoice, delivered TODAY.
 *
 * The delivery event is `now` rather than a date inside the window on purpose:
 * `withdrawal` is a fourteen-day reason measured from delivery, so a claim
 * against a March order could not be raised through the real graph at all in a
 * suite run in September. The claim's own `raised_at` is the column the report
 * reads, and it is backdated afterwards where a case needs it to be.
 */
async function deliveredOrder(opts: {
  number: string;
  paidAt: string;
  lines: LineSpec[];
  currency?: string;
}) {
  const email = `buyer-${uid()}@x.com`;
  const user = await prisma.user.create({ data: { email } });
  const created = await makeFiscalOrder({
    number: opts.number,
    userId: user.id,
    email,
    currency: opts.currency ?? "EUR",
    paidAt: new Date(opts.paidAt),
    lines: opts.lines.map((line) => ({
      title: line.title,
      quantity: line.quantity ?? 1,
      unitPriceMinor: line.grossMinor,
      netMinor: Math.round((line.grossMinor / 122) * 100),
      taxMinor: line.grossMinor - Math.round((line.grossMinor / 122) * 100),
    })),
  });
  for (const line of created.lines) {
    const spec = opts.lines.find((l) => l.title === line.title);
    if (spec) {
      await prisma.orderLine.update({
        where: { id: line.id },
        data: { productEntryId: spec.entryId },
      });
    }
  }
  await prisma.order.update({ where: { id: created.id }, data: { stateKey: "delivered" } });
  await prisma.orderEvent.create({
    data: { orderId: created.id, type: "delivered", createdAt: new Date() },
  });
  const order = await findOrderById(created.id);
  if (!order) throw new Error("fixture order vanished");
  return { user, order };
}

async function invoiceFor(orderId: string): Promise<string> {
  const order = await findOrderById(orderId);
  const invoice = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, order!));
  if (!invoice) throw new Error("fixture invoice not issued");
  return invoice.id;
}

/** Drive one claim through the real graph, to a finalised or rejected end. */
async function finalisedClaim(opts: {
  userId: string;
  orderId: string;
  orderLineId: string;
  reasonKey?: string;
  outcome?: "ACCEPTED" | "REJECTED";
  quantity?: number;
}) {
  const reasonKey = opts.reasonKey ?? "withdrawal";
  const outcome = opts.outcome ?? "ACCEPTED";
  const claim = await raiseClaim(opts.userId, {
    orderId: opts.orderId,
    reasonKey,
    items: [{ orderLineId: opts.orderLineId, quantity: opts.quantity ?? 1 }],
    ...(reasonKey === "withdrawal"
      ? {}
      : {
          evidenceAssetIds: [
            await evidenceAssetFor({ orderId: opts.orderId, userId: opts.userId }),
          ],
        }),
  });
  await transitionClaim(claim.id, "received", { kind: "system", reason: "t" }, {});
  const loaded = await prisma.claim.findUniqueOrThrow({
    where: { id: claim.id },
    include: { items: true },
  });
  await decideClaimItem(claim.id, {
    ...inRootOrg,
    claimItemId: loaded.items[0]!.id,
    outcome,
    ...(outcome === "REJECTED" ? { rejectedReason: "Not as sent" } : {}),
    actorId: opts.userId,
  });
  await transitionClaim(claim.id, "inspected", { kind: "system", reason: "t" }, {});
  await transitionClaim(
    claim.id,
    outcome === "ACCEPTED" ? "finalised" : "rejected",
    { kind: "system", reason: "t" },
    {},
  );
  return claim;
}

/** A claim written straight in, where the case controls the dates. */
async function bareClaim(opts: {
  order: { id: string; email: string | null };
  orderLineId: string;
  reasonKey: string;
  stateKey: string;
  raisedAt?: string;
  requestedQty?: number;
  acceptedQty?: number;
  outcome?: "PENDING" | "ACCEPTED" | "REJECTED";
}) {
  return prisma.claim.create({
    data: {
      claimNumber: `C-${uid()}`,
      orderId: opts.order.id,
      email: opts.order.email,
      reasonKey: opts.reasonKey,
      stateKey: opts.stateKey,
      raisedAt: new Date(opts.raisedAt ?? IN_WINDOW),
      items: {
        create: [
          {
            orderLineId: opts.orderLineId,
            requestedQty: opts.requestedQty ?? 1,
            acceptedQty: opts.acceptedQty ?? 0,
            outcome: opts.outcome ?? "PENDING",
          },
        ],
      },
    },
  });
}

/**
 * The note a finalisation would issue, issued at a chosen date.
 *
 * Through `issueCreditNote` — M40 T40.3c's single issuing point — with exactly
 * the reference the claim effect uses, so a case about a period boundary is
 * still a case about a real document.
 */
function creditNoteForClaim(opts: {
  claimId: string;
  invoiceId: string;
  grossMinor: number;
  at: string;
}) {
  return prisma.$transaction((tx) =>
    issueCreditNote(tx, {
      invoiceId: opts.invoiceId,
      selection: { by: "amount", grossMinor: opts.grossMinor },
      refundReference: `claim:${opts.claimId}`,
      reasonKey: "claim.reason.withdrawal",
      at: new Date(opts.at),
    }),
  );
}

interface ReasonRow {
  reasonKey: string;
  reasonName: string;
  currency: string;
  claimsRaised: number;
  claimsResolved: number;
  claimsRejected: number;
  claimsOpen: number;
  itemsRequested: number;
  itemsAccepted: number;
  creditedMinor: number;
  creditNotes: number;
}

interface ProductRow {
  entryId: string;
  title: string;
  claims: number;
  unitsClaimed: number;
  unitsAccepted: number;
  unitsRejected: number;
  unitsSold: number;
  returnRatePercent: number | null;
}

// --- AC1: volume and credited value, by reason and by product ---------------

describe("T43.2e AC1 — volume and credited value", () => {
  it("reports claims and the money a REAL finalisation credited, by reason", async () => {
    const coat = await product("coat");
    const { user, order } = await deliveredOrder({
      number: "R-1",
      paidAt: new Date().toISOString(),
      lines: [
        { entryId: coat, title: "Coat", grossMinor: 122_00 },
        { entryId: coat, title: "Scarf", grossMinor: 61_00 },
      ],
    });
    await invoiceFor(order.id);
    const claim = await finalisedClaim({
      userId: user.id,
      orderId: order.id,
      orderLineId: order.lines[0]!.id,
    });

    // The note M40's own effect issued, read back rather than assumed — this is
    // what makes every other case's `claim:<id>` reference a real contract.
    const note = await prisma.legalDocument.findFirstOrThrow({
      where: { kind: "CREDIT_NOTE", paymentReference: `claim:${claim.id}` },
    });
    expect(note.grossMinor).toBe(122_00);

    const rows = (await report(BY_REASON, {}, NOW_WINDOW)).rows as unknown as ReasonRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reasonKey: "withdrawal",
      currency: "EUR",
      claimsRaised: 1,
      claimsResolved: 1,
      claimsRejected: 0,
      claimsOpen: 0,
      itemsRequested: 1,
      itemsAccepted: 1,
      creditedMinor: 122_00,
      creditNotes: 1,
    });
    // The reason's own NAME, joined from the vocabulary rather than the key
    // echoed back — a report read by a human names the reason.
    expect(rows[0]!.reasonName).not.toBe("withdrawal");
  });

  it("reports units and the sold denominator, by product", async () => {
    const coat = await product("coat");
    const scarf = await product("scarf");
    const { user, order } = await deliveredOrder({
      number: "R-2",
      paidAt: new Date().toISOString(),
      lines: [
        { entryId: coat, title: "Coat", grossMinor: 122_00, quantity: 4 },
        { entryId: scarf, title: "Scarf", grossMinor: 61_00, quantity: 2 },
      ],
    });
    await invoiceFor(order.id);
    await finalisedClaim({
      userId: user.id,
      orderId: order.id,
      orderLineId: order.lines[0]!.id,
      quantity: 1,
    });

    const rows = (await report(BY_PRODUCT, {}, NOW_WINDOW)).rows as unknown as ProductRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entryId: coat,
      title: "Coat",
      claims: 1,
      unitsClaimed: 1,
      unitsAccepted: 1,
      unitsRejected: 0,
      unitsSold: 4,
      returnRatePercent: 25,
    });
    // The scarf sold and came back from nobody, so it is not a returns row.
    expect(rows.some((row) => row.entryId === scarf)).toBe(false);
  });

  it("splits a reason claimed in two currencies into two rows", async () => {
    const coat = await product("coat");
    const eur = await deliveredOrder({
      number: "R-3-EUR",
      paidAt: "2026-03-02T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    const gbp = await deliveredOrder({
      number: "R-3-GBP",
      paidAt: "2026-03-03T09:00:00Z",
      currency: "GBP",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 90_00 }],
    });
    await bareClaim({
      order: { id: eur.order.id, email: eur.order.email },
      orderLineId: eur.order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });
    await bareClaim({
      order: { id: gbp.order.id, email: gbp.order.email },
      orderLineId: gbp.order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });

    const rows = (await report(BY_REASON)).rows as unknown as ReasonRow[];
    // Two rows rather than one figure that is the sum of two different things.
    expect(rows.map((row) => row.currency).sort()).toEqual(["EUR", "GBP"]);
    expect(rows.every((row) => row.claimsRaised === 1)).toBe(true);
  });

  it("narrows to one reason when asked", async () => {
    const coat = await product("coat");
    const { order } = await deliveredOrder({
      number: "R-4",
      paidAt: "2026-03-02T09:00:00Z",
      lines: [
        { entryId: coat, title: "Coat", grossMinor: 122_00 },
        { entryId: coat, title: "Scarf", grossMinor: 61_00 },
      ],
    });
    const target = { id: order.id, email: order.email };
    await bareClaim({
      order: target,
      orderLineId: order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });
    await bareClaim({
      order: target,
      orderLineId: order.lines[1]!.id,
      reasonKey: "wrong_item",
      stateKey: "raised",
    });

    const all = (await report(BY_REASON)).rows as unknown as ReasonRow[];
    expect(all).toHaveLength(2);
    const one = (await report(BY_REASON, { reasonKey: "damaged" })).rows as unknown as ReasonRow[];
    expect(one.map((row) => row.reasonKey)).toEqual(["damaged"]);
  });
});

// --- AC2: a rejected claim counts, and credits nothing -----------------------

describe("T43.2e AC2 — rejected claims", () => {
  it("counts a rejected claim in volume and gives it no credited value", async () => {
    const coat = await product("coat");
    const { user, order } = await deliveredOrder({
      number: "R-5",
      paidAt: new Date().toISOString(),
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00, quantity: 2 }],
    });
    await invoiceFor(order.id);
    const claim = await finalisedClaim({
      userId: user.id,
      orderId: order.id,
      orderLineId: order.lines[0]!.id,
      outcome: "REJECTED",
    });

    // The rejection went through the real graph, so this is M40's own answer
    // about whether a refused return credits anything.
    expect(
      await prisma.legalDocument.count({
        where: { kind: "CREDIT_NOTE", paymentReference: `claim:${claim.id}` },
      }),
    ).toBe(0);

    const rows = (await report(BY_REASON, {}, NOW_WINDOW)).rows as unknown as ReasonRow[];
    expect(rows[0]).toMatchObject({
      claimsRaised: 1,
      claimsRejected: 1,
      claimsResolved: 0,
      itemsRequested: 1,
      // Requested but not accepted: the ask is a fact about the product, the
      // acceptance is a fact about the decision, and they are separate columns.
      itemsAccepted: 0,
      creditedMinor: 0,
      creditNotes: 0,
    });

    const products = (await report(BY_PRODUCT, {}, NOW_WINDOW)).rows as unknown as ProductRow[];
    expect(products[0]).toMatchObject({
      claims: 1,
      unitsClaimed: 1,
      unitsAccepted: 0,
      unitsRejected: 1,
      unitsSold: 2,
      // Claimed over sold, not accepted over sold: a refused return still says
      // something about the listing.
      returnRatePercent: 50,
    });
    expect(String((await report(BY_REASON, {}, NOW_WINDOW)).meta?.rejectedNote)).toMatch(
      /no credited value/,
    );
  });

  it("counts an open claim as open rather than resolved", async () => {
    const coat = await product("coat");
    const { order } = await deliveredOrder({
      number: "R-6",
      paidAt: "2026-03-02T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    await bareClaim({
      order: { id: order.id, email: order.email },
      orderLineId: order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "received",
    });

    const rows = (await report(BY_REASON)).rows as unknown as ReasonRow[];
    expect(rows[0]).toMatchObject({
      claimsRaised: 1,
      claimsOpen: 1,
      claimsResolved: 0,
      claimsRejected: 0,
      creditedMinor: 0,
    });
  });
});

// --- AC3: the return rate, and the empty denominator ------------------------

describe("T43.2e AC3 — the return rate", () => {
  it("reports no rate for a product returned in the window but sold outside it", async () => {
    const coat = await product("coat");
    const { order } = await deliveredOrder({
      number: "R-7",
      paidAt: BEFORE_WINDOW,
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    await bareClaim({
      order: { id: order.id, email: order.email },
      orderLineId: order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });

    const result = await report(BY_PRODUCT);
    const rows = result.rows as unknown as ProductRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.unitsSold).toBe(0);
    // NULL, not 0 and not Infinity. An empty denominator is not a rate of
    // nothing, and the meta says so rather than leaving a blank to guess at.
    expect(rows[0]!.returnRatePercent).toBeNull();
    expect(result.meta?.productsWithoutSales).toBe(1);
    expect(String(result.meta?.productsWithoutSalesNote)).toMatch(/blank rather than zero/);
  });

  it("measures the rate against units sold in the SAME window", async () => {
    const coat = await product("coat");
    // Sold four in the window and four before it. Only the window's four are
    // the denominator, which is what "for the same period" means.
    const inside = await deliveredOrder({
      number: "R-8-IN",
      paidAt: "2026-03-04T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00, quantity: 4 }],
    });
    await deliveredOrder({
      number: "R-8-OUT",
      paidAt: BEFORE_WINDOW,
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00, quantity: 4 }],
    });
    await bareClaim({
      order: { id: inside.order.id, email: inside.order.email },
      orderLineId: inside.order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });

    const rows = (await report(BY_PRODUCT)).rows as unknown as ProductRow[];
    expect(rows[0]).toMatchObject({ unitsClaimed: 1, unitsSold: 4, returnRatePercent: 25 });
  });

  it("carries no money column, and says why", async () => {
    const definition = getReport(BY_PRODUCT);
    expect(definition?.columns.some((column) => column.type === "money")).toBe(false);
    const result = await report(BY_PRODUCT);
    // The gap is stated in the payload rather than left as an absence somebody
    // fills in with an assumption.
    expect(String(result.meta?.noCreditedValueNote)).toMatch(/pro-rata/);
    expect(String(result.meta?.noCreditedValueNote)).toMatch(/commerce\.returns_by_reason/);
  });
});

// --- AC4: credited value reconciles with the credit notes -------------------

describe("T43.2e AC4 — reconciliation with the credit notes", () => {
  it("matches the claim-caused notes for the period, and excludes the others", async () => {
    const coat = await product("coat");
    const { user, order } = await deliveredOrder({
      number: "R-9",
      paidAt: new Date().toISOString(),
      lines: [
        { entryId: coat, title: "Coat", grossMinor: 122_00 },
        { entryId: coat, title: "Scarf", grossMinor: 61_00 },
      ],
    });
    const invoiceId = await invoiceFor(order.id);
    await finalisedClaim({
      userId: user.id,
      orderId: order.id,
      orderLineId: order.lines[0]!.id,
    });

    // A goodwill credit against the SAME invoice in the SAME window, which is
    // not a return. A report that summed every note in the period would fold
    // this in and reconcile against the wrong total.
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 20_00 },
        refundReference: "goodwill:late-delivery",
        reasonKey: "order.refund.goodwill",
      }),
    );

    const notes = await prisma.legalDocument.findMany({
      where: { kind: "CREDIT_NOTE" },
      select: { grossMinor: true, paymentReference: true },
    });
    expect(notes).toHaveLength(2);
    const fromClaims = notes
      .filter((note) => note.paymentReference?.startsWith("claim:"))
      .reduce((sum, note) => sum + note.grossMinor, 0);

    const rows = (await report(BY_REASON, {}, NOW_WINDOW)).rows as unknown as ReasonRow[];
    const credited = rows.reduce((sum, row) => sum + row.creditedMinor, 0);
    expect(credited).toBe(fromClaims);
    expect(credited).toBe(122_00);
    // And is NOT the sum of every note in the period.
    expect(credited).not.toBe(notes.reduce((sum, note) => sum + note.grossMinor, 0));
  });

  it("buckets volume on the raise date and credited value on the note's date", async () => {
    const coat = await product("coat");

    // Raised BEFORE the window, credited inside it: value with no volume.
    const early = await deliveredOrder({
      number: "R-10-EARLY",
      paidAt: "2026-01-05T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    const earlyInvoice = await invoiceFor(early.order.id);
    const earlyClaim = await bareClaim({
      order: { id: early.order.id, email: early.order.email },
      orderLineId: early.order.lines[0]!.id,
      reasonKey: "withdrawal",
      stateKey: "finalised",
      raisedAt: BEFORE_WINDOW,
      acceptedQty: 1,
      outcome: "ACCEPTED",
    });
    await creditNoteForClaim({
      claimId: earlyClaim.id,
      invoiceId: earlyInvoice,
      grossMinor: 122_00,
      at: IN_WINDOW,
    });

    // Raised INSIDE the window, credited after it: volume with no value.
    const late = await deliveredOrder({
      number: "R-10-LATE",
      paidAt: "2026-03-05T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 61_00 }],
    });
    const lateInvoice = await invoiceFor(late.order.id);
    const lateClaim = await bareClaim({
      order: { id: late.order.id, email: late.order.email },
      orderLineId: late.order.lines[0]!.id,
      reasonKey: "withdrawal",
      stateKey: "finalised",
      raisedAt: IN_WINDOW,
      acceptedQty: 1,
      outcome: "ACCEPTED",
    });
    await creditNoteForClaim({
      claimId: lateClaim.id,
      invoiceId: lateInvoice,
      grossMinor: 61_00,
      at: AFTER_WINDOW,
    });

    const result = await report(BY_REASON);
    const rows = result.rows as unknown as ReasonRow[];
    // ONE row: the same reason and currency, with the two halves of the outer
    // join landing on it. The volume is the LATE claim; the money is the EARLY
    // one's note. Neither figure is the other's claim.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reasonKey: "withdrawal",
      claimsRaised: 1,
      creditedMinor: 122_00,
      creditNotes: 1,
    });
    expect(String(result.meta?.dateBasis)).toMatch(/RAISED/);
  });

  it("credits only notes whose reference NAMES a claim, not any that embeds its id", async () => {
    const coat = await product("coat");
    const { order } = await deliveredOrder({
      number: "R-13",
      paidAt: "2026-03-02T09:00:00Z",
      lines: [
        { entryId: coat, title: "Coat", grossMinor: 122_00 },
        { entryId: coat, title: "Scarf", grossMinor: 61_00 },
      ],
    });
    const invoiceId = await invoiceFor(order.id);
    const claim = await bareClaim({
      order: { id: order.id, email: order.email },
      orderLineId: order.lines[0]!.id,
      reasonKey: "withdrawal",
      stateKey: "finalised",
      acceptedQty: 1,
      outcome: "ACCEPTED",
    });
    await creditNoteForClaim({ claimId: claim.id, invoiceId, grossMinor: 122_00, at: IN_WINDOW });

    // A note carrying the SAME claim id under a different five-character
    // prefix. The join reads the id from character seven, so the prefix check
    // is the only thing separating `claim:<id>` from `order:<id>` — and a
    // credit that is not a return must not become returned value. Written
    // because dropping the prefix check broke nothing else in this file.
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 20_00 },
        refundReference: `order:${claim.id}`,
        reasonKey: "order.refund.goodwill",
        at: new Date(IN_WINDOW),
      }),
    );

    const rows = (await report(BY_REASON)).rows as unknown as ReasonRow[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ creditedMinor: 122_00, creditNotes: 1 });
  });

  it("shows a credited reason with no claims raised in the window at all", async () => {
    const coat = await product("coat");
    const early = await deliveredOrder({
      number: "R-11",
      paidAt: "2026-01-05T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    const invoiceId = await invoiceFor(early.order.id);
    const claim = await bareClaim({
      order: { id: early.order.id, email: early.order.email },
      orderLineId: early.order.lines[0]!.id,
      reasonKey: "withdrawal",
      stateKey: "finalised",
      raisedAt: BEFORE_WINDOW,
      acceptedQty: 1,
      outcome: "ACCEPTED",
    });
    await creditNoteForClaim({
      claimId: claim.id,
      invoiceId,
      grossMinor: 122_00,
      at: IN_WINDOW,
    });

    const rows = (await report(BY_REASON)).rows as unknown as ReasonRow[];
    // The credited half of the outer join standing alone. A plain join would
    // drop this money out of the period entirely.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reasonKey: "withdrawal",
      claimsRaised: 0,
      claimsResolved: 0,
      creditedMinor: 122_00,
      creditNotes: 1,
    });
  });
});

// --- the engine's contract --------------------------------------------------

describe("T43.2e — the definitions carry their weight", () => {
  it("refuses both reports to an actor without the order-report grant", async () => {
    actor = { ...actor, grants: [] };
    await expect(report(BY_REASON)).rejects.toThrow();
    await expect(report(BY_PRODUCT)).rejects.toThrow();
  });

  it("returns a well-formed empty result for a period with no claims", async () => {
    const byReason = await report(BY_REASON);
    expect(byReason.rows).toEqual([]);
    expect(byReason.meta?.claimsRaised).toBe(0);
    const byProduct = await report(BY_PRODUCT);
    expect(byProduct.rows).toEqual([]);
    expect(byProduct.meta?.products).toBe(0);
  });

  it("carries no PII, on aggregates built from orders that have plenty", async () => {
    const coat = await product("coat");
    const { order } = await deliveredOrder({
      number: "R-12",
      paidAt: "2026-03-02T09:00:00Z",
      lines: [{ entryId: coat, title: "Coat", grossMinor: 122_00 }],
    });
    await bareClaim({
      order: { id: order.id, email: order.email },
      orderLineId: order.lines[0]!.id,
      reasonKey: "damaged",
      stateKey: "raised",
    });

    const payload = JSON.stringify([await report(BY_REASON), await report(BY_PRODUCT)]);
    expect(payload).not.toContain(order.email);
    expect(payload).not.toContain("Giulia");
  });
});
