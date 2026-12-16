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
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { paymentsApi } = await import("../../src/modules/payments/public/index.js");
const { settle } = await import("../../src/services/payments/payment-settlement.service.js");
const { RELAY_PROVIDER_KEY, fixtureGateway } = await import("../fixtures/payments/providers.js");
const { createInvoice, findInvoice } =
  await import("../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, notifications, prepareStorage, providerRefOf, resetAll, started } =
  await import("../endpoint/payments/_fixtures.js");

/**
 * 🔒 Money that arrives for an attempt that was closed, or for a record that
 * was paid, is never dropped (the review of M81, P2).
 *
 * Three ways it used to be: the payer cancelled and paid all the same, and
 * the confirmation found a CANCELLED row and returned; the return was read
 * before the payer had paid, closed the attempt, and the real payment then
 * moved nothing; and a second payment of a record already paid was confirmed
 * with nobody told. Each is asserted on the MODULE's row and on what the
 * operators were sent, because a status alone says nothing about what the
 * money bought.
 *
 * The rule under test is `payment-settlement.service.ts`'s table: a gateway's
 * (or a relay's) confirmation for the attempt's own amount confirms an attempt
 * that ended without money, and an operator's does not.
 */

let app: FastifyInstance;
const WITH = composeUnits(selectModules([...MODULES]).units);

beforeAll(async () => {
  await prepareStorage();
  app = await buildApp({ modules: [...MODULES] });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetAll(resetDatabase);
  vi.clearAllMocks();
});

const attemptOf = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
const comeBack = async (ref: string) => {
  const res = await app.inject({
    method: "GET",
    url: `/payments/return/fixture_redirect?ref=${ref}`,
  });
  expect(res.statusCode, res.body.slice(0, 300)).toBe(303);
  return new URL(String(res.headers.location)).searchParams.get("status");
};
const reviews = () => notifications(notifyMock.notify, "payments.needs_review");

/** An invoice of 50,000 and an attempt to pay it through the redirect gateway. */
async function owing() {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
  const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
  return { owner, invoice, payment, ref: await providerRefOf(payment.transactionId) };
}

describe("a gateway's confirmation for an attempt that had ended without money (review P2a)", () => {
  it("P2a — the payer cancels the payment and pays at the gateway all the same: the CANCELLED attempt is confirmed and the record is paid, once", async () => {
    const { owner, invoice, payment, ref } = await owing();
    const cancelled = await app.inject({
      method: "POST",
      url: `/me/payments/${payment.transactionId}/cancel`,
      headers: { cookie: owner.cookie },
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await attemptOf(payment.transactionId)).toMatchObject({ status: "CANCELLED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", closedCount: 1 });

    // The gateway's page was still open in another tab.
    fixtureGateway.pay(ref);
    expect(await comeBack(ref)).toBe("paid");

    const row = await attemptOf(payment.transactionId);
    expect(row).toMatchObject({ status: "CONFIRMED", opsFlag: null });
    // What it was is kept: closed, and then paid.
    expect(row.cancelledAt).not.toBeNull();
    expect(row.confirmedAt).not.toBeNull();
    expect(
      await findInvoice(invoice.id),
      "the money is at the gateway and the invoice is unpaid: the confirmation was dropped",
    ).toMatchObject({ status: "PAID", paidCount: 1, paidTransactionId: payment.transactionId });
    expect(reviews()).toEqual([]);

    // And the browser coming back again is told the same, and nothing more happens.
    expect(await comeBack(ref)).toBe("paid");
    expect(await findInvoice(invoice.id)).toMatchObject({ paidCount: 1 });
  });

  it.each([
    ["cancelled", "CANCELLED", () => fixtureGateway.cancel] as const,
    ["failed", "FAILED", () => fixtureGateway.decline] as const,
  ])(
    "P2a — a return read while the gateway said %s closes the attempt %s; the payer then pays, and the next return confirms it",
    async (answer, status, close) => {
      const { invoice, payment, ref } = await owing();
      close().call(fixtureGateway, ref);
      expect(await comeBack(ref)).toBe(answer);
      expect(await attemptOf(payment.transactionId)).toMatchObject({ status });

      fixtureGateway.pay(ref);
      expect(await comeBack(ref)).toBe("paid");

      expect(await attemptOf(payment.transactionId)).toMatchObject({
        status: "CONFIRMED",
        opsFlag: null,
      });
      expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
    },
  );

  it("P2a — a late confirmation is compared like any other: another amount reopens nothing, and the operators are told of the mismatch", async () => {
    const { invoice, payment, ref } = await owing();
    fixtureGateway.cancel(ref);
    expect(await comeBack(ref)).toBe("cancelled");

    fixtureGateway.pay(ref, { amountMinor: 49_999 });
    // Not "paid": nothing was confirmed.
    expect(await comeBack(ref)).toBe("failed");

    expect(await attemptOf(payment.transactionId)).toMatchObject({
      status: "CANCELLED",
      opsFlag: "payments.amount_mismatch",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
    expect(notifications(notifyMock.notify, "payments.amount_mismatch")).toHaveLength(1);
  });

  it("P2a — an operator's refusal stays final against an operator's confirmation (409, nothing told), and a gateway's word is what still confirms it", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
    const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const desk = await asAdminWithCapability(app, ["payments:review"]);
    const act = (action: "confirm" | "reject", payload?: object) =>
      app.inject({
        method: "POST",
        url: `/admin/payments/transactions/${payment.transactionId}/${action}`,
        headers: { cookie: desk.cookie },
        ...(payload ? { payload } : {}),
      });
    expect((await act("reject", { reason: "Not our account." })).statusCode).toBe(200);

    const again = await act("confirm");
    expect(again.statusCode).toBe(409);
    // And beneath the route: an operator's evidence is not what reopens.
    const byOperator = await runInComposition(WITH, () =>
      settle(payment.transactionId, "CONFIRMED", {
        by: { kind: "operator", userId: desk.id },
        amountMinor: 50_000,
        currencyCode: "EUR",
        source: "offline-confirm",
      }),
    );
    expect(byOperator).toMatchObject({ changed: false, mismatch: false, unapplied: null });
    expect(await attemptOf(payment.transactionId)).toMatchObject({ status: "FAILED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });

    // The gateway then reports the money: a fact no refusal makes untrue.
    const ref = await providerRefOf(payment.transactionId);
    fixtureGateway.pay(ref);
    expect(await comeBack(ref)).toBe("paid");
    expect(await attemptOf(payment.transactionId)).toMatchObject({ status: "CONFIRMED" });
    expect(await findInvoice(invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
  });
});

describe("a second payment of a record that is already paid (review P2c)", () => {
  it("P2c — both attempts of one invoice are paid: the first pays it; the second is confirmed, marked `payments.not_applied`, the operators are told once, and the browser is not told it paid", async () => {
    const { owner, invoice, payment: first, ref: firstRef } = await owing();
    const second = await started(app, owner.cookie, invoice.id, METHOD.redirect);
    const secondRef = await providerRefOf(second.transactionId);
    expect(second.transactionId).not.toBe(first.transactionId);

    fixtureGateway.pay(firstRef);
    expect(await comeBack(firstRef)).toBe("paid");
    vi.clearAllMocks();

    fixtureGateway.pay(secondRef);
    // 🔒 The money did arrive, and it bought nothing: "paid" would be a lie.
    expect(await comeBack(secondRef)).toBe("failed");

    // The gateway holds it, so the attempt is CONFIRMED; it is the operator's.
    expect(await attemptOf(second.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidTransactionId: first.transactionId,
    });
    expect(reviews()).toHaveLength(1);
    expect(reviews()[0]).toMatchObject({
      payload: {
        transactionId: second.transactionId,
        flag: "payments.not_applied",
        reason: "The invoice was already paid by another payment.",
        status: "CONFIRMED",
        amountMinor: "50000",
        currency: "EUR",
        source: "payment-return:fixture_redirect",
      },
      options: { dedupeKey: `payment-needs-review:${second.transactionId}:payments.not_applied` },
    });
    // The payer is not written to as if the second payment had bought something.
    expect(notifications(notifyMock.notify, "payments.confirmed")).toEqual([]);

    // The browser again, and the gateway again: the same answer, no second alert.
    expect(await comeBack(secondRef)).toBe("failed");
    expect(reviews()).toHaveLength(1);
  });

  it("P2c — the same through a relay: the module is told the money was not applied, with why, and is told so again on a repeat", async () => {
    const owner = await asUser(app);
    const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
    const start = () =>
      runInComposition(WITH, () =>
        paymentsApi.start({
          payable: { kind: "fixture_invoice", id: invoice.id },
          methodKey: METHOD.relay,
          actor: { userId: owner.id },
        }),
      );
    const relay = (session: Awaited<ReturnType<typeof start>>) =>
      runInComposition(WITH, () =>
        paymentsApi.confirmByRelay({
          providerKey: RELAY_PROVIDER_KEY,
          providerRef: session.next.kind === "relay" ? session.next.reference : "",
          amountMinor: 50_000,
          currencyCode: "EUR",
        }),
      );
    const first = await start();
    const second = await start();

    expect(await relay(first)).toEqual({
      found: true,
      changed: true,
      mismatch: false,
      applied: true,
      unapplied: null,
    });
    expect(await relay(second)).toEqual({
      found: true,
      changed: true,
      mismatch: false,
      applied: false,
      unapplied: "The invoice was already paid by another payment.",
    });
    // The other party repeats itself: still not applied, and nothing new is told.
    expect(await relay(second)).toMatchObject({ changed: false, applied: false, unapplied: null });
    expect(reviews()).toHaveLength(1);
    expect(await attemptOf(second.transactionId)).toMatchObject({
      status: "CONFIRMED",
      opsFlag: "payments.not_applied",
    });
  });
});
