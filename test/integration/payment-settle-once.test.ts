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
const { asUser } = await import("../helpers/actors.js");
const { settlePaymentTransactionInTx } =
  await import("../../src/repositories/payments/payment-transaction.repository.js");
const { settlePaymentByProviderRef } =
  await import("../../src/services/payments/payment-settlement.service.js");
const { fixtureGateway } = await import("../fixtures/payments/providers.js");
const { createInvoice, findInvoice, invoicePayableKind } =
  await import("../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, prepareStorage, providerRefOf, resetAll, started } =
  await import("../endpoint/payments/_fixtures.js");

/**
 * 🔒 Two confirmations of one attempt tell its payable kind ONCE (M81 T81.8
 * AC3): the return requested twice, or the webhook and the return arriving
 * together.
 *
 * Asserted on the MODULE's row (`paid_count`), not on the transaction's
 * status: two settlements that both wrote CONFIRMED leave one CONFIRMED row,
 * and the money was still handed over twice.
 *
 * ## Why the first two cases stage the race by hand
 *
 * Two requests cannot reach the case a check-then-write loses to, because the
 * losing case needs a status that is written and NOT YET COMMITTED (the lane
 * contract's recipe for a guard that rests on a conditional write). So one
 * settlement is opened on a connection of its own and stopped before its
 * commit: it has written CONFIRMED and told the kind. A second confirmation
 * then runs. Its conditional write BLOCKS on the row, the first commits, and
 * the write matches nothing, so the kind is not told again. A settlement that
 * read the status first, saw PENDING (the uncommitted write is invisible to
 * it) and then wrote and told the kind would leave `paid_count` at 2.
 *
 * The third case races real requests and asserts the same number. It is true,
 * and it is the weaker one: `app.inject` calls mostly serialise, so it catches
 * a settlement with no guard at all and can pass over a check-then-write.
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
});

/** An invoice, an attempt for it through the redirect gateway, paid there. */
async function paidAtTheGateway() {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
  const payment = await started(app, owner.cookie, invoice.id, METHOD.redirect);
  const ref = await providerRefOf(payment.transactionId);
  fixtureGateway.pay(ref);
  return { invoice, payment, ref };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once some session is waiting on a lock for a write to the ledger. */
async function someoneWaitsOnTheLedger(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row] = await prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT count(*) AS waiting FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND query ILIKE '%payment_transactions%'`;
    if (Number(row?.waiting ?? 0) > 0) return;
    await sleep(25);
  }
  throw new Error(
    "no confirmation blocked on the attempt's row: the second settlement did not write under " +
      "the first one's lock, so this case staged nothing",
  );
}

/**
 * One settlement, open and not committed: the status is written and the kind
 * is told, exactly as `settle` does it, on a connection of its own. Returns
 * the commit.
 */
async function settlementInFlight(
  transactionId: string,
  invoiceId: string,
  detail: { reopen?: boolean } = {},
) {
  let commit!: () => void;
  const released = new Promise<void>((resolve) => (commit = resolve));
  let written!: () => void;
  const holding = new Promise<void>((resolve) => (written = resolve));

  const done = prisma.$transaction(
    async (tx) => {
      const moved = await settlePaymentTransactionInTx(tx, transactionId, "CONFIRMED", detail);
      expect(moved, "the staged settlement did not move the attempt").toBe(true);
      await invoicePayableKind.implementation.onConfirmed(tx, invoiceId, {
        transactionId,
        providerKey: "fixture_redirect",
        providerRef: null,
        amountMinor: 50_000,
        currencyCode: "EUR",
        confirmedBy: { kind: "gateway" },
        late: false,
      });
      written();
      await released;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
  await holding;
  return { commit, done };
}

describe("a payment confirmed twice tells its payable kind once (T81.8 AC3)", () => {
  it("AC3 — the webhook's settlement is in flight when the browser returns: the return waits, and tells the kind nothing more", async () => {
    const { invoice, payment, ref } = await paidAtTheGateway();
    const first = await settlementInFlight(payment.transactionId, invoice.id);

    // The browser comes back while the first settlement has not committed.
    const returning = app.inject({
      method: "GET",
      url: `/payments/return/fixture_redirect?ref=${ref}`,
    });
    await someoneWaitsOnTheLedger();
    first.commit();
    await first.done;
    const res = await returning;

    expect(res.statusCode).toBe(303);
    // The browser is still told the truth: the payment is paid.
    expect(new URL(String(res.headers.location)).searchParams.get("status")).toBe("paid");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: payment.transactionId },
    });
    expect(row.status).toBe("CONFIRMED");
    expect(
      (await findInvoice(invoice.id))?.paidCount,
      "the kind was told twice: the second confirmation acted on a status it read before the first committed",
    ).toBe(1);
  });

  it("AC3 — a second delivery of the confirmation arrives while the first is in flight: the same", async () => {
    const { invoice, payment, ref } = await paidAtTheGateway();
    const first = await settlementInFlight(payment.transactionId, invoice.id);

    const redelivered = settlePaymentByProviderRef(
      ref,
      "CONFIRMED",
      {
        by: { kind: "gateway" },
        amountMinor: 50_000,
        currencyCode: "EUR",
        source: "payment-webhook:fixture_redirect",
      },
      "fixture_redirect",
    );
    await someoneWaitsOnTheLedger();
    first.commit();
    await first.done;

    // Found, and not the one that moved it.
    expect(await redelivered).toEqual({ found: true, changed: false });
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
  });

  it("review P2 — a late confirmation arrives twice: of two confirmations of a CANCELLED attempt, the second waits on the first and tells the kind nothing more", async () => {
    // The payer cancelled, and paid at the gateway all the same. The gateway's
    // confirmation reopens the attempt (review P2), by the same conditional
    // write with two more statuses in its precondition; so the staging is the
    // one above, from CANCELLED. A reopening that read the status first would
    // see CANCELLED twice (the first one's CONFIRMED is not committed) and
    // tell the kind twice.
    const { invoice, payment, ref } = await paidAtTheGateway();
    await settlePaymentByProviderRef(
      ref,
      "CANCELLED",
      { source: "payment-return:fixture_redirect" },
      "fixture_redirect",
    );
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: payment.transactionId } }),
    ).toMatchObject({ status: "CANCELLED" });
    const late = {
      by: { kind: "gateway" },
      amountMinor: 50_000,
      currencyCode: "EUR",
      source: "payment-webhook:fixture_redirect",
    } as const;

    const first = await settlementInFlight(payment.transactionId, invoice.id, { reopen: true });
    const second = settlePaymentByProviderRef(ref, "CONFIRMED", late, "fixture_redirect");
    await someoneWaitsOnTheLedger();
    first.commit();
    await first.done;

    expect(await second).toEqual({ found: true, changed: false });
    expect(
      (await findInvoice(invoice.id))?.paidCount,
      "the kind was told twice of one late payment",
    ).toBe(1);
    // And once more after both: the same news a third time.
    expect(await settlePaymentByProviderRef(ref, "CONFIRMED", late, "fixture_redirect")).toEqual({
      found: true,
      changed: false,
    });
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
    expect(
      await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: payment.transactionId } }),
    ).toMatchObject({ status: "CONFIRMED", opsFlag: null });
  });

  it("review P2 — eight late confirmations of a CANCELLED attempt at once confirm it once (a race of real calls: the weaker case)", async () => {
    const { invoice, payment, ref } = await paidAtTheGateway();
    await settlePaymentByProviderRef(
      ref,
      "CANCELLED",
      { source: "payment-return:fixture_redirect" },
      "fixture_redirect",
    );

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        settlePaymentByProviderRef(
          ref,
          "CONFIRMED",
          {
            by: { kind: "gateway" },
            amountMinor: 50_000,
            currencyCode: "EUR",
            source: "payment-webhook:fixture_redirect",
          },
          "fixture_redirect",
        ),
      ),
    );

    expect(results.filter((result) => result.changed)).toHaveLength(1);
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
    expect(
      await prisma.paymentTransaction.count({
        where: { id: payment.transactionId, status: "CONFIRMED" },
      }),
    ).toBe(1);
  });

  it("AC3 — the return requested eight times at once settles once (a race of real requests: the weaker case)", async () => {
    const { invoice, payment, ref } = await paidAtTheGateway();

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.inject({ method: "GET", url: `/payments/return/fixture_redirect?ref=${ref}` }),
      ),
    );

    expect(new Set(results.map((res) => res.statusCode))).toEqual(new Set([303]));
    expect(new Set(results.map((res) => res.headers.location)).size).toBe(1);
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
    expect(
      await prisma.paymentTransaction.count({
        where: { id: payment.transactionId, status: "CONFIRMED" },
      }),
    ).toBe(1);
  });
});
