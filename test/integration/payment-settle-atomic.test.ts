import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { asAdminWithCapability, asUser } = await import("../helpers/actors.js");
const { settlePaymentByProviderRef } =
  await import("../../src/services/payments/payment-settlement.service.js");
const { ValidationError } = await import("../../src/utils/app-error.js");
const { createInvoice, findInvoice, invoiceFaults } =
  await import("../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, notifications, prepareStorage, providerRefOf, resetAll, started } =
  await import("../endpoint/payments/_fixtures.js");

/**
 * 🔒 The attempt's status and what its kind writes are ONE transaction
 * (M81 T81.8, D81.5): a kind that fails leaves the attempt where it was.
 *
 * The other order is the defect this task was opened for, seen from the other
 * side: a status that moved while the module's row did not is money recorded
 * as received that the person does not have. So the fixture's kind writes its
 * row and then throws, and three things are read afterwards: the attempt (not
 * settled), the kind's own row (its write is gone with the rollback), and what
 * anybody was told (nothing). Then the fault is cleared and the SAME
 * confirmation settles, which is what "left where it was" has to mean: nothing
 * about the failure stops the gateway's next delivery.
 */

let app: FastifyInstance;

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  invoiceFaults.onConfirmed = null;
  invoiceFaults.onClosed = null;
  await resetAll(resetDatabase);
  vi.clearAllMocks();
});

const attemptOf = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
const told = () => notifyMock.notify.mock.calls.map(([event]) => event as string);

describe("a kind that fails leaves the attempt where it was (T81.8)", () => {
  it("onConfirmed throws a FAULT: the attempt stays PENDING, the kind's write is rolled back, nobody is told and nothing is marked; the next delivery settles", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const ref = await providerRefOf(payment.transactionId);
    vi.clearAllMocks();
    const confirm = () =>
      settlePaymentByProviderRef(
        ref,
        "CONFIRMED",
        {
          by: { kind: "gateway" },
          amountMinor: 50_000,
          currencyCode: "EUR",
          source: "fixture-webhook",
        },
        "fixture_redirect",
      );

    invoiceFaults.onConfirmed = new Error("the module's own write failed");
    await expect(confirm()).rejects.toThrow("the module's own write failed");

    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "PENDING",
      confirmedAt: null,
      opsFlag: null,
    });
    // The kind DID write before it threw; the write went with the transaction.
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "OPEN",
      paidCount: 0,
      paidTransactionId: null,
    });
    expect(told()).toEqual([]);

    invoiceFaults.onConfirmed = null;
    expect(await confirm()).toEqual({ found: true, changed: true });
    expect(await attemptOf(payment.transactionId)).toMatchObject({ status: "CONFIRMED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
    expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(1);
  });

  it("review P4 — onConfirmed REFUSES (an error of the application's own, a 4xx): the attempt stays PENDING and the kind's write is rolled back, and the attempt is marked `payments.apply_refused` and the operators told, outside the transaction; a redelivery is refused again without a second alert, and applies once the reason is gone", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const ref = await providerRefOf(payment.transactionId);
    vi.clearAllMocks();
    const confirm = () =>
      settlePaymentByProviderRef(
        ref,
        "CONFIRMED",
        {
          by: { kind: "gateway" },
          amountMinor: 50_000,
          currencyCode: "EUR",
          source: "fixture-webhook",
        },
        "fixture_redirect",
      );
    const reviews = () => notifications(notifyMock.notify, "payments.needs_review");

    // What a ledger's ceiling throws: a decision, which the next delivery
    // meets again for as long as nothing about the record changes.
    invoiceFaults.onConfirmed = new ValidationError(
      { amountMinor: "wallet.amount_too_large" },
      { messageKey: "wallet.amount_too_large" },
    );
    // The gateway is NOT answered that the delivery was taken: it sends it again.
    await expect(confirm()).rejects.toMatchObject({ messageKey: "wallet.amount_too_large" });

    // Rolled back, as any failure of the kind is...
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
    // ...and SAID, which a rolled-back transaction cannot do for itself.
    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "PENDING",
      confirmedAt: null,
      opsFlag: "payments.apply_refused",
    });
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0]).toMatchObject({
      payload: {
        transactionId: payment.transactionId,
        flag: "payments.apply_refused",
        status: "PENDING",
        source: "fixture-webhook",
      },
      options: {
        dedupeKey: `payment-needs-review:${payment.transactionId}:payments.apply_refused`,
      },
    });
    expect(reviews()[0]?.payload.reason).toContain("wallet.amount_too_large");
    expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(0);

    // The redelivery: the same refusal, and nobody is told a second time.
    await expect(confirm()).rejects.toMatchObject({ messageKey: "wallet.amount_too_large" });
    expect(reviews()).toHaveLength(1);

    // The reason is gone: the next delivery applies, and the mark comes off.
    invoiceFaults.onConfirmed = null;
    expect(await confirm()).toEqual({ found: true, changed: true });
    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: null,
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
    expect(notifications(notifyMock.notify, "payments.confirmed")).toHaveLength(1);
  });

  it("onClosed throws: an operator's refusal leaves the attempt PENDING, the kind's write is rolled back and the payer is not told", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 9_000 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.offline);
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    vi.clearAllMocks();
    const refuse = () =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${payment.transactionId}/reject`,
        headers: { cookie: desk.cookie },
        payload: { reason: "Not our account." },
      });

    invoiceFaults.onClosed = new Error("the module's own write failed");
    expect((await refuse()).statusCode).toBe(500);

    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "PENDING",
      failedAt: null,
      reason: null,
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ closedCount: 0, closeReason: null });
    expect(notifications(notifyMock.notify, "payments.rejected")).toHaveLength(0);

    invoiceFaults.onClosed = null;
    expect((await refuse()).statusCode).toBe(200);
    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "FAILED",
      reason: "Not our account.",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({
      closedCount: 1,
      closeReason: "Not our account.",
    });
    expect(notifications(notifyMock.notify, "payments.rejected")).toHaveLength(1);
  });
});
