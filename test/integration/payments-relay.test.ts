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
const { paymentsApi } = await import("../../src/modules/payments/public/index.js");
const { RELAY_PROVIDER_KEY, REDIRECT_PROVIDER_KEY } =
  await import("../fixtures/payments/providers.js");
const { createInvoice, findInvoice } =
  await import("../fixtures/modules/payable-invoices/module.js");
const { METHOD, MODULES, notifications, prepareStorage, resetAll } =
  await import("../endpoint/payments/_fixtures.js");

/**
 * `paymentsApi.confirmByRelay` (M81 T81.8 AC12, and AC4's fourth path): a
 * confirmation that reaches a MODULE and not a webhook of ours, as a
 * messenger's in-chat invoice does. The module relays what the other party
 * said, and it is settled like every other confirmation: compared with the
 * attempt's amount, written once.
 *
 * Driven through the contract a module calls, in an instance with no shop
 * (AC15). `buildApp` installs the composition for code outside a request,
 * which is where a module's own handler runs.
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

/** An invoice owing 50,000 and an attempt whose invoice another party collects. */
async function relayed(methodKey: string = METHOD.relay) {
  const owner = await asUser(app);
  const invoice = await createInvoice({ userId: owner.id, amountMinor: 50_000 });
  const session = await paymentsApi.start({
    payable: { kind: "fixture_invoice", id: invoice.id },
    methodKey,
    actor: { userId: owner.id },
  });
  return { owner, invoice, session };
}

const statusOf = async (transactionId: string) =>
  (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: transactionId } })).status;

describe("paymentsApi.confirmByRelay (T81.8)", () => {
  it("the session of a relay method carries the reference the other party will name", async () => {
    const { session } = await relayed();
    expect(session.next.kind).toBe("relay");
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: session.transactionId },
    });
    expect(session.next).toEqual({ kind: "relay", reference: row.providerRef });
    expect(row).toMatchObject({ providerKey: RELAY_PROVIDER_KEY, status: "PENDING" });
  });

  it("AC12 — for a PENDING attempt's reference and the right amount it settles, once", async () => {
    const { invoice, session } = await relayed();
    const reference = session.next.kind === "relay" ? session.next.reference : "";
    const notice = {
      providerKey: RELAY_PROVIDER_KEY,
      providerRef: reference,
      amountMinor: 50_000,
      currencyCode: "EUR",
      bankRef: "charge-771",
    };

    expect(await paymentsApi.confirmByRelay(notice)).toEqual({
      found: true,
      changed: true,
      mismatch: false,
      applied: true,
      unapplied: null,
    });
    // The other party tells the module again: nothing more happens.
    expect(await paymentsApi.confirmByRelay(notice)).toEqual({
      found: true,
      changed: false,
      mismatch: false,
      applied: true,
      unapplied: null,
    });

    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: session.transactionId },
    });
    expect(row).toMatchObject({ status: "CONFIRMED", bankRef: "charge-771", opsFlag: null });
    expect(await findInvoice(invoice.id)).toMatchObject({
      status: "PAID",
      paidCount: 1,
      paidTransactionId: session.transactionId,
      paidBy: "relay",
    });
  });

  it("AC12 — for an unknown reference it answers found: false and writes nothing", async () => {
    const { invoice, session } = await relayed();
    const before = await prisma.paymentTransaction.findMany();

    expect(
      await paymentsApi.confirmByRelay({
        providerKey: RELAY_PROVIDER_KEY,
        providerRef: "fxi_nobody_started_this",
        amountMinor: 50_000,
        currencyCode: "EUR",
      }),
    ).toEqual({
      found: false,
      changed: false,
      mismatch: false,
      applied: false,
      unapplied: null,
    });

    expect(await prisma.paymentTransaction.findMany()).toEqual(before);
    expect(await statusOf(session.transactionId)).toBe("PENDING");
    expect((await findInvoice(invoice.id))?.paidCount).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("a reference that is another provider's is not found either: a relay confirms only its own attempts", async () => {
    const { invoice, session } = await relayed(METHOD.redirect);
    const row = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: session.transactionId },
    });
    expect(row.providerKey).toBe(REDIRECT_PROVIDER_KEY);

    expect(
      await paymentsApi.confirmByRelay({
        providerKey: RELAY_PROVIDER_KEY,
        providerRef: row.providerRef!,
        amountMinor: 50_000,
        currencyCode: "EUR",
      }),
    ).toEqual({
      found: false,
      changed: false,
      mismatch: false,
      applied: false,
      unapplied: null,
    });
    expect(await statusOf(session.transactionId)).toBe("PENDING");
    expect((await findInvoice(invoice.id))?.paidCount).toBe(0);
  });

  it("AC4 — a relayed confirmation for another amount or currency settles nothing, and ops is told once", async () => {
    const { invoice, session } = await relayed();
    const reference = session.next.kind === "relay" ? session.next.reference : "";
    const said = { providerKey: RELAY_PROVIDER_KEY, providerRef: reference };

    for (const wrong of [
      { ...said, amountMinor: 5_000, currencyCode: "EUR" },
      { ...said, amountMinor: 50_000, currencyCode: "IRR" },
      { ...said, amountMinor: 5_000, currencyCode: "EUR" },
    ]) {
      expect(await paymentsApi.confirmByRelay(wrong)).toEqual({
        found: true,
        changed: false,
        mismatch: true,
        applied: false,
        unapplied: null,
      });
      const row = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: session.transactionId },
      });
      expect(row).toMatchObject({
        status: "PENDING",
        opsFlag: "payments.amount_mismatch",
        confirmedAt: null,
      });
      expect(await findInvoice(invoice.id)).toMatchObject({ status: "OPEN", paidCount: 0 });
    }
    const told = notifications(notifyMock.notify, "payments.amount_mismatch");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({
      reportedAmountMinor: "5000",
      expectedAmountMinor: "50000",
      source: `payment-relay:${RELAY_PROVIDER_KEY}`,
    });

    // The attempt is still usable: the right notice settles it.
    expect(
      await paymentsApi.confirmByRelay({ ...said, amountMinor: 50_000, currencyCode: "EUR" }),
    ).toEqual({
      found: true,
      changed: true,
      mismatch: false,
      applied: true,
      unapplied: null,
    });
    expect((await findInvoice(invoice.id))?.paidCount).toBe(1);
  });

  /**
   * 🔒 One charge of the other party pays one attempt (the review of M81, P3).
   *
   * A relayed notice names the other party's own id of the charge. Where the
   * party can be asked, it is asked about that id, and its answer says the
   * charge is paid and for how much: nothing in it says which attempt it
   * paid. So one real charge could be presented for every open attempt of the
   * same amount. The ledger holds a charge to one attempt per provider, by a
   * unique index, and these read the MODULE's rows: how many invoices one
   * charge paid.
   */
  describe("one charge pays one attempt (review P3)", () => {
    const noticeFor = (
      session: Awaited<ReturnType<typeof relayed>>["session"],
      chargeId: string,
    ) => ({
      providerKey: RELAY_PROVIDER_KEY,
      providerRef: session.next.kind === "relay" ? session.next.reference : "",
      amountMinor: 50_000,
      currencyCode: "EUR",
      chargeId,
    });
    const rowOf = (id: string) => prisma.paymentTransaction.findUniqueOrThrow({ where: { id } });
    const reviews = () => notifications(notifyMock.notify, "payments.needs_review");

    it("P3 — a charge that paid one attempt, presented for another open attempt of the same amount, settles nothing: the second is marked `payments.charge_reused` and the operators are told once", async () => {
      const first = await relayed();
      const second = await relayed();

      expect(await paymentsApi.confirmByRelay(noticeFor(first.session, "charge-77"))).toMatchObject(
        {
          changed: true,
          applied: true,
        },
      );
      vi.clearAllMocks();
      const reused = await paymentsApi.confirmByRelay(noticeFor(second.session, "charge-77"));

      expect(reused).toMatchObject({
        found: true,
        changed: false,
        mismatch: false,
        applied: false,
      });
      expect(reused.unapplied).toMatch(/charge-77 already paid another payment \(PAY-/);
      expect(await rowOf(first.session.transactionId)).toMatchObject({
        status: "CONFIRMED",
        providerChargeId: "charge-77",
        opsFlag: null,
      });
      // Still open: the real charge for it can arrive. Marked, and nothing paid.
      expect(await rowOf(second.session.transactionId)).toMatchObject({
        status: "PENDING",
        providerChargeId: null,
        opsFlag: "payments.charge_reused",
      });
      expect(await findInvoice(second.invoice.id), "one charge paid two invoices").toMatchObject({
        status: "OPEN",
        paidCount: 0,
      });
      expect(reviews()).toHaveLength(1);
      expect(reviews()[0]?.payload).toMatchObject({
        transactionId: second.session.transactionId,
        flag: "payments.charge_reused",
        status: "PENDING",
      });

      // Presented again: the same refusal, and nobody is told a second time.
      await paymentsApi.confirmByRelay(noticeFor(second.session, "charge-77"));
      expect(reviews()).toHaveLength(1);
      // A charge of its own then pays it.
      expect(
        await paymentsApi.confirmByRelay(noticeFor(second.session, "charge-78")),
      ).toMatchObject({
        changed: true,
        applied: true,
      });
      expect(await findInvoice(second.invoice.id)).toMatchObject({ status: "PAID", paidCount: 1 });
    });

    it("P3 — one charge presented for two attempts AT ONCE pays one of them: the index decides, not a read before the write", async () => {
      const first = await relayed();
      const second = await relayed();

      const results = await Promise.all([
        paymentsApi.confirmByRelay(noticeFor(first.session, "charge-90")),
        paymentsApi.confirmByRelay(noticeFor(second.session, "charge-90")),
      ]);

      expect(results.filter((result) => result.changed)).toHaveLength(1);
      const invoices = await Promise.all(
        [first, second].map(({ invoice }) => findInvoice(invoice.id)),
      );
      expect(invoices.map((invoice) => invoice?.paidCount).sort()).toEqual([0, 1]);
      expect(
        await prisma.paymentTransaction.count({ where: { providerChargeId: "charge-90" } }),
      ).toBe(1);
      expect(
        await prisma.paymentTransaction.count({ where: { opsFlag: "payments.charge_reused" } }),
      ).toBe(1);
    });

    it("P3 — the same charge for the SAME attempt again is the same news; a second, different charge for it is marked `payments.second_charge`", async () => {
      const { session, invoice } = await relayed();
      await paymentsApi.confirmByRelay(noticeFor(session, "charge-1"));
      vi.clearAllMocks();

      expect(await paymentsApi.confirmByRelay(noticeFor(session, "charge-1"))).toMatchObject({
        changed: false,
        applied: true,
        unapplied: null,
      });
      expect(await rowOf(session.transactionId)).toMatchObject({ opsFlag: null });
      expect(reviews()).toEqual([]);

      // The payer was charged a second time for the one invoice.
      await paymentsApi.confirmByRelay(noticeFor(session, "charge-2"));
      expect(await rowOf(session.transactionId)).toMatchObject({
        status: "CONFIRMED",
        providerChargeId: "charge-1",
        opsFlag: "payments.second_charge",
      });
      expect(reviews()).toHaveLength(1);
      expect(reviews()[0]?.payload.reason).toContain("charge-2");
      expect(await findInvoice(invoice.id)).toMatchObject({ paidCount: 1 });
    });

    it("P3 — the same charge id at another provider is another charge", async () => {
      const first = await relayed();
      await paymentsApi.confirmByRelay(noticeFor(first.session, "charge-5"));
      const other = await relayed(METHOD.redirect);
      // Another provider's attempt, settled by its own path with the same id.
      await prisma.paymentTransaction.update({
        where: { id: other.session.transactionId },
        data: { providerChargeId: "charge-5" },
      });
      expect(
        await prisma.paymentTransaction.count({ where: { providerChargeId: "charge-5" } }),
      ).toBe(2);
    });
  });
});
