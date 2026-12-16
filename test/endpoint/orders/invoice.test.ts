import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Customer } from "./_fixtures.js";

/**
 * Endpoint QA — GET /me/orders/{id}/invoice  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/orders/GET_me_orders_id_invoice.md
 * Depends on: GET /me/orders/{id} (the same visibility rule).
 *
 * 🔴 THIS ENDPOINT HAS TWO IMPLEMENTATIONS, AND THEY DO NOT AGREE.
 *
 * `getMyInvoice` answers from the STORED `LegalDocument` where one exists
 * (M40 T40.2e) and otherwise COMPUTES an invoice from the order. Every scenario
 * below states which path it is on, because the two differ in exactly the
 * properties an invoice is supposed to have — see S9 and S10, and issues #872
 * and #874.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  documentRenderQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectError, expectNoPii } = await import("../../helpers/contract.js");
const { makeCustomer, makeOrder, setSetting, MONEY } = await import("./_fixtures.js");
const { issueInvoiceForOrder } = await import("../../../src/services/invoice/invoice.service.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

const invoice = (customer: Customer, id: string) =>
  app.inject({
    method: "GET",
    url: `/me/orders/${id}/invoice`,
    headers: { cookie: customer.cookie },
  });

/** Issue the order's stored fiscal document, the way the settle effect does. */
async function issue(orderId: string): Promise<void> {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    include: { lines: true, events: true },
  });
  await prisma.$transaction((tx) => issueInvoiceForOrder(tx, order as never));
}

describe("GET /me/orders/{id}/invoice — the customer's own invoice data", () => {
  it("S1 200 — a paid order with a stored document reproduces the document's figures", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    await issue(order.id);

    const res = await invoice(customer, order.id);
    expect(res.statusCode).toBe(200);
    const body = res.json().invoice;
    expect(body.orderNumber).toBe(order.orderNumber);
    expect(body.totals).toMatchObject({
      totalCents: MONEY.totalCents,
      netCents: MONEY.netCents,
      vatCents: MONEY.vatCents,
    });
    // The effective rate is worked back from the money rather than read from a
    // setting, so a rate change cannot rewrite what an old invoice charged.
    expect(body.totals.vatRatePercent).toBe(22);
    expect(body.customer.email).toBe(customer.email);
  });

  it("S2 200 — an order with no stored document is still answered, from the order itself", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    // Deliberately NOT issued. This is the documented fallback: an order the
    // backfill reported as insufficient, or one placed before M40.
    const res = await invoice(customer, order.id);
    expect(res.statusCode).toBe(200);
    expect(res.json().invoice.totals).toMatchObject({
      totalCents: MONEY.totalCents,
      netCents: MONEY.netCents,
      vatCents: MONEY.vatCents,
    });
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("S3 200 — 🔴 the tax components, the jurisdiction and the currency come from the order's own snapshot (bundle AC 4)", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });

    const res = await invoice(customer, order.id);
    const body = res.json().invoice;
    // Each of these has a live source it could have come from instead — the tax
    // engine, the zone table, the currency setting — so naming the frozen value
    // is the assertion. A recomputed invoice would agree today and diverge the
    // first time a rate moved.
    expect(body.taxBreakdown).toEqual([
      { key: "vat_it", label: "IVA 22%", percent: 22, amountMinor: MONEY.vatCents },
    ]);
    expect(body.jurisdictions).toEqual([
      {
        countryCode: "IT",
        regionCode: null,
        zoneKey: "eu-it",
        components: [{ key: "vat_it", percent: 22, kind: "VAT" }],
      },
    ]);
    expect(body.currency).toBe("EUR");
    expect(body.taxNoteKey).toBe("tax.note.it_standard");
    expect(body.taxNoteKeys).toEqual(["tax.note.it_standard"]);
    expect(body.reverseCharge).toBe(false);
  });

  it("S4 200 — 🔴 a stored document does not move when the ORDER underneath it is amended", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    await issue(order.id);
    const before = (await invoice(customer, order.id)).json().invoice;

    // Move the order's money and its tax split underneath the issued document.
    await prisma.order.update({
      where: { id: order.id },
      data: {
        totalCents: 99999,
        netCents: 81966,
        vatCents: 18033,
        taxBreakdown: [{ key: "vat_it", label: "IVA 5%", percent: 5, amountMinor: 1 }],
      },
    });

    const after = (await invoice(customer, order.id)).json().invoice;
    // An issued invoice is immutable. That is the whole of M40, and it is only
    // demonstrated by changing the thing it was derived from.
    expect(after.totals).toEqual(before.totals);
    expect(after.taxBreakdown).toEqual(before.taxBreakdown);
  });

  it("S5 409 — an unpaid order has no invoice yet", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({ userId: customer.id, email: customer.email });
    const res = await invoice(customer, order.id);
    expectError(res, 409, "CONFLICT");
    // And no number was burned on the way to the refusal.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.invoiceNumber).toBeNull();
  });

  it("S6 404 — 🔴 another customer's invoice is refused, identically to one that does not exist (bundle AC 4)", async () => {
    const mine = await makeCustomer(app);
    const theirs = await makeCustomer(app);
    const foreign = await makeOrder({
      userId: theirs.id,
      email: theirs.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    await issue(foreign.id);

    const cross = await invoice(mine, foreign.id);
    const nowhere = await invoice(mine, "cmnot0000000000000000000");
    expectError(cross, 404, "NOT_FOUND");
    // Compared rather than each checked: a 404 that differed by a word would
    // tell a stranger which order ids have invoices behind them.
    expect(cross.body).toBe(nowhere.body);
  });

  it("S7 404 — a DRAFT has no customer-facing invoice", async () => {
    const customer = await makeCustomer(app);
    const draft = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "draft",
      paid: true,
    });
    expectError(await invoice(customer, draft.id), 404, "NOT_FOUND");
  });

  it("S8 401 — no cookie and a garbage token are both refused", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
    });
    expectError(await app.inject({ method: "GET", url: `/me/orders/${order.id}/invoice` }), 401);
    expectError(
      await app.inject({
        method: "GET",
        url: `/me/orders/${order.id}/invoice`,
        headers: { cookie: "access_token=not-a-jwt" },
      }),
      401,
    );
  });

  it("S9 200 — 🔴 on the computed path the SELLER is read live, so a reprint renames it (issue #874)", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });

    const before = (await invoice(customer, order.id)).json().invoice.seller;
    await setSetting("legal_name", "Renamed Holdings SpA");
    await setSetting("vat_number", "IT99999999999");
    const after = (await invoice(customer, order.id)).json().invoice.seller;

    // The same invoice, reprinted, now names a different seller and a different
    // VAT number. The service's own comment two lines below the call says
    // "Everything below reads the ORDER ... never the shop's live
    // configuration"; `getLegalEntity()` is awaited in the statement above it.
    expect(
      after.legalName,
      "issue #874 appears fixed — the computed invoice no longer follows the live legal " +
        "entity; invert this assertion and assert the seller is frozen",
    ).not.toBe(before.legalName);
    expect(after.vatNumber).toBe("IT99999999999");
    // The money did NOT move, which is what makes this a seller bug and not a
    // wholesale recomputation.
    const totals = (await invoice(customer, order.id)).json().invoice.totals;
    expect(totals.totalCents).toBe(MONEY.totalCents);
  });

  it("S10 200 — 🔴 two different orders are shown the SAME invoice number (issue #872)", async () => {
    // A modern order: full snapshot, so it gets a stored document numbered
    // from the M40 series.
    const alice = await makeCustomer(app);
    const modern = await makeOrder({
      userId: alice.id,
      email: alice.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    await issue(modern.id);

    // A legacy order: no snapshot and no per-line split, which is exactly what
    // `documentInsufficiency` refuses a document for. Its number is minted by
    // `ensureInvoiceNumber`, which counts `Order.invoiceNumber` — a counter the
    // M40 series cannot see, over the same `INV-<year>-` namespace.
    const bob = await makeCustomer(app);
    const legacy = await makeOrder({
      userId: bob.id,
      email: bob.email,
      stateKey: "paid",
      paid: true,
      legacyLines: true,
    });

    const hers = (await invoice(alice, modern.id)).json().invoice.invoiceNumber;
    const his = (await invoice(bob, legacy.id)).json().invoice.invoiceNumber;

    expect(hers).toMatch(/^INV-\d{4}-\d{6}$/);
    expect(
      his,
      "issue #872 appears fixed — the two allocators no longer collide; invert this " +
        "assertion and require the numbers to differ",
    ).toBe(hers);
    // Two customers, two orders, one fiscal number. The database cannot see it:
    // the uniqueness constraints are per-table and the numbers live in two.
    expect(modern.id).not.toBe(legacy.id);
  });

  it("S11 200 — the invoice number is allocated once and does not change on a re-read", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      legacyLines: true,
    });
    const first = (await invoice(customer, order.id)).json().invoice.invoiceNumber;
    const second = (await invoice(customer, order.id)).json().invoice.invoiceNumber;
    expect(second).toBe(first);
    // Once on the row, too — a second allocation would burn a number.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.invoiceNumber).toBe(first);
  });

  it("S12 200 — no credential material and no payment secret reach the invoice", async () => {
    const customer = await makeCustomer(app);
    const order = await makeOrder({
      userId: customer.id,
      email: customer.email,
      stateKey: "paid",
      paid: true,
      withSnapshot: true,
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { paymentIntentId: `pi_secret_${order.id}` },
    });
    await issue(order.id);

    const res = await invoice(customer, order.id);
    expectNoPii(res.json());
    expect(res.body).not.toContain("pi_secret_");
    // The seller's configuration is a shop secret in the sense that matters
    // here: the customer is told what they paid, never how the shop is set up.
    expect(res.body).not.toContain("rulesSnapshot");
  });
});
