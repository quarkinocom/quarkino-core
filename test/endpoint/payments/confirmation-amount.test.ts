import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const SECRET = "paysec_t81_8";
process.env.PAYMENT_WEBHOOK_SECRET = SECRET;

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { fixtureGateway } = await import("../../fixtures/payments/providers.js");
const { createInvoice, findInvoice } =
  await import("../../fixtures/modules/payable-invoices/module.js");
const { settle } = await import("../../../src/services/payments/payment-settlement.service.js");
const { METHOD, MODULES, notifications, prepareStorage, providerRefOf, resetAll, started } =
  await import("./_fixtures.js");

/**
 * 🔒 One settle, and it compares the amount (M81 T81.8 AC4, D81.6).
 *
 * A confirmation whose amount or currency is not the attempt's settles
 * nothing, whichever door it came through: the attempt stays open, it is
 * marked, the payable kind is told nothing, and ops is told once. Three of the
 * four confirmation paths are HTTP and are held here, each with its own case,
 * because a check that one path skips is a check an attacker walks around;
 * the fourth, a module's relay, is `test/integration/payments-relay.test.ts`.
 *
 * Each case also confirms the RIGHT amount afterwards and watches it settle:
 * a refusal that left the attempt unusable would pass every "nothing settled"
 * assertion here and strand a payer's money.
 */

let app: FastifyInstance;

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetAll(resetDatabase);
  vi.clearAllMocks();
  process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
});

/** A person with an invoice owing 50,000 and one open attempt for it. */
async function attempt(methodKey: string = METHOD.redirect) {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
  const payment = await started(app, owner.cookie, invoice.id, methodKey);
  return { owner, invoice, payment, ref: await providerRefOf(payment.transactionId) };
}

/** Nothing settled: the attempt is open and marked, and the module's row was not touched. */
async function expectRefused(transactionId: string, invoiceId: string): Promise<void> {
  await expectPersisted(
    "paymentTransaction",
    { id: transactionId },
    { status: "PENDING", opsFlag: "payments.amount_mismatch", confirmedAt: null },
  );
  expect(await findInvoice(invoiceId)).toMatchObject({ status: "OPEN", paidCount: 0 });
  expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(0);
}

describe("POST /webhooks/payment/{providerKey} — AC4, a webhook's confirmation is compared with the attempt", () => {
  const deliver = (payload: Record<string, unknown>) => {
    const raw = JSON.stringify(payload);
    return app.inject({
      method: "POST",
      url: "/webhooks/payment/fixture_redirect",
      headers: {
        "content-type": "application/json",
        "x-signature": createHmac("sha256", SECRET).update(raw).digest("hex"),
      },
      payload: raw,
    });
  };

  it("another amount, another currency, and no amount at all each settle nothing, and ops is told once", async () => {
    const { invoice, payment, ref } = await attempt();
    const confirmed = { providerRef: ref, status: "confirmed" };

    for (const wrong of [
      { ...confirmed, amountMinor: 1, currencyCode: "EUR" },
      { ...confirmed, amountMinor: 50_000, currencyCode: "USD" },
      { ...confirmed, currencyCode: "EUR" },
      { ...confirmed, amountMinor: "50000", currencyCode: "EUR" },
      confirmed,
    ]) {
      // Accepted as a delivery, so the gateway does not retry it for ever.
      expect((await deliver(wrong)).statusCode, JSON.stringify(wrong)).toBe(202);
      await expectRefused(payment.transactionId, invoice.id);
    }
    const told = notifications(notifyMock.notify, "payments.amount_mismatch");
    expect(told, "ops is told once per attempt, however often the gateway repeats").toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({
      transactionId: payment.transactionId,
      expectedAmountMinor: "50000",
      expectedCurrency: "EUR",
      reportedAmountMinor: "1",
      reportedCurrency: "EUR",
      kind: "fixture_invoice",
      source: "payment-webhook:fixture_redirect",
    });
    expect(told[0]!.options.dedupeKey).toBe(`payment-amount-mismatch:${payment.transactionId}`);

    // The attempt is still usable: the right confirmation settles it.
    expect(
      (await deliver({ ...confirmed, amountMinor: 50_000, currencyCode: "eur" })).statusCode,
    ).toBe(202);
    await expectPersisted(
      "paymentTransaction",
      { id: payment.transactionId },
      { status: "CONFIRMED" },
    );
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
  });
});

describe("GET /payments/return/{providerKey} — AC4, a return's confirmation is compared with the attempt", () => {
  const comeBack = (ref: string) =>
    app.inject({ method: "GET", url: `/payments/return/fixture_redirect?ref=${ref}` });

  it("a gateway that confirms another amount, or another currency, settles nothing, and the browser is not told it was paid", async () => {
    const underpaid = await attempt();
    fixtureGateway.pay(underpaid.ref, { amountMinor: 500 });
    const otherCurrency = await attempt();
    fixtureGateway.pay(otherCurrency.ref, { currencyCode: "USD" });

    for (const { invoice, payment, ref } of [underpaid, otherCurrency]) {
      const res = await comeBack(ref);
      expect(res.statusCode).toBe(303);
      const location = new URL(String(res.headers.location));
      expect(location.searchParams.get("status")).toBe("failed");
      expect(location.searchParams.get("result")).toBe("failed");
      await expectRefused(payment.transactionId, invoice.id);
      // Coming back again tells ops nothing more.
      await comeBack(ref);
    }
    expect(notifications(notifyMock.notify, "payments.amount_mismatch")).toHaveLength(2);

    // The gateway then reports what was owed, and the same return settles.
    fixtureGateway.pay(underpaid.ref);
    expect(
      new URL(String((await comeBack(underpaid.ref)).headers.location)).searchParams.get("status"),
    ).toBe("paid");
    expect(await findInvoice(underpaid.invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
  });
});

describe("POST /admin/payments/transactions/{id}/confirm — AC4, an operator's approval is evidence of the attempt's own amount", () => {
  it("the approval settles for the attempt's amount, and operator evidence of another amount is refused like any other", async () => {
    const approved = await attempt(METHOD.offline);
    const admin = await asAdminWithCapability(app, ["payments:review"]);

    const res = await app.inject({
      method: "POST",
      url: `/admin/payments/transactions/${approved.payment.transactionId}/confirm`,
      headers: { cookie: admin.cookie },
    });

    // The desk passes no amount of its own: what it compared the receipt with
    // IS the attempt, so the approval is not refused as a mismatch.
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    await expectPersisted(
      "paymentTransaction",
      { id: approved.payment.transactionId },
      { status: "CONFIRMED", amountMinor: 50_000, opsFlag: null },
    );
    expect(await findInvoice(approved.invoice.id)).toMatchObject({
      paidCount: 1,
      paidBy: "operator",
    });
    expect(notifications(notifyMock.notify, "payments.amount_mismatch")).toHaveLength(0);

    // 🔒 And being an operator exempts nothing. The same settle, handed an
    // operator's evidence of another amount, refuses it: the comparison is the
    // function's, not a courtesy its callers extend.
    const other = await attempt(METHOD.offline);
    vi.clearAllMocks();
    // (Called here as the desk calls it: `buildApp` installed this instance's
    // composition for code outside a request.)
    const refused = await settle(other.payment.transactionId, "CONFIRMED", {
      by: { kind: "operator", userId: admin.id },
      amountMinor: 49_999,
      currencyCode: "EUR",
      source: "offline-confirm",
      operator: { adminUserId: admin.id, capabilities: new Set() },
    });
    expect(refused).toMatchObject({ changed: false, mismatch: true });
    await expectRefused(other.payment.transactionId, other.invoice.id);
  });
});
