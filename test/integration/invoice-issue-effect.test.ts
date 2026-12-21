import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { listOrderEffects, getOrderEffect, invalidEffectKeys } =
  await import("../../src/services/order/workflow/effect-registry.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Issuing the invoice as a workflow effect (M40 T40.2b).
 *
 * What this replaces minted a number LAZILY, the first time somebody asked for
 * an invoice — so an order's invoice date was the date a customer happened to
 * click through to it, which is not a fiscal fact about anything.
 */
describe("issue_invoice as a workflow effect (M40 T40.2b)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function pendingOrder(number = "ORD-4001") {
    const order = await makeFiscalOrder({
      number,
      lines: [{ title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    // Back to the state the settle transition starts from. The fixture builds a
    // paid order because most suites want one; this one wants to watch the
    // payment land.
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "pending_payment", paymentStatus: "PENDING", paidAt: null },
    });
    return order;
  }

  const settle = (orderId: string) =>
    transitionOrder(orderId, "paid", { kind: "system", reason: "test" }, {});

  // --- AC5: no transition, no document --------------------------------------

  it("leaves an order that never reaches the issuing transition with no invoice and no number", async () => {
    const order = await pendingOrder();
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);
    // And nothing was taken from the series either — a lazy mechanism would
    // have minted one the first time anybody looked.
    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.currentValue).toBe(0);
  });

  // --- the issue happens at the business moment ------------------------------

  it("issues the invoice when the payment settles, dated from the settlement", async () => {
    const order = await pendingOrder();
    await settle(order.id);

    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: order.id },
    });
    expect(document.kind).toBe("INVOICE");
    expect(document.documentNumber).toMatch(/^INV-\d{4}-000001$/);

    const settled = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // The invoice is dated from when the money arrived, not from when somebody
    // first asked to see it.
    expect(document.issuedAt.getTime()).toBe(settled.paidAt!.getTime());
    expect(document.effectiveAt.getTime()).toBe(settled.paidAt!.getTime());
  });

  it("🔴 F-135: an order no invoice can be issued for says so, on itself and to operations", async () => {
    const order = await pendingOrder();
    await prisma.orderLine.updateMany({ where: { orderId: order.id }, data: { taxCents: null } });
    await settle(order.id);

    // The money counts all the same.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).stateKey).toBe(
      "paid",
    );
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);
    const events = await prisma.orderEvent.findMany({
      where: { orderId: order.id, type: "invoice_not_issued" },
    });
    expect(events, "nothing on the order says it has no invoice").toHaveLength(1);
    expect(JSON.stringify(events[0]!.metadata)).toContain("taxCents");
    const told = mockNotify.notify.mock.calls.filter(
      ([key]) => key === "order.invoice_not_issued.ops",
    );
    expect(told, "operations were not told").toHaveLength(1);
    expect(told[0]![1]).toMatchObject({ orderNumber: order.orderNumber });
  });

  // --- AC1: replay ----------------------------------------------------------

  it("issues exactly one invoice however many times the transition is replayed", async () => {
    const order = await pendingOrder();
    await settle(order.id);
    // A retried Stripe webhook re-runs the transition. Attempting the move again
    // from `paid` has nowhere to go, so drive the effect the way a replay does:
    // put the order back and settle again.
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "pending_payment", paymentStatus: "PENDING" },
    });
    await settle(order.id);

    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(1);
    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    // And the second attempt took no second number.
    expect(series.currentValue).toBe(1);
  });

  // --- AC2: the document and the state move commit together ------------------

  it("leaves neither the invoice nor the state change when the transaction fails", async () => {
    const order = await pendingOrder();

    // An effect that runs AFTER the invoice and throws. This is the injected
    // failure on the far side of the issue: if the two were not in one
    // transaction, the invoice would survive an order that never became paid.
    await prisma.orderTransition.update({
      where: { key: "settle_payment" },
      data: { effectKeys: ["effect.issue_invoice", "effect.this_key_does_not_exist"] },
    });
    bustWorkflowCache();

    await expect(settle(order.id)).rejects.toThrow();

    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.stateKey).toBe("pending_payment");
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);
    // The number the failed issue took is BACK, not burned — the property the
    // whole numbering design exists for.
    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.currentValue).toBe(0);
  });

  it("issues the next order the number the failed one would have had", async () => {
    const failing = await pendingOrder("ORD-4101");
    await prisma.orderTransition.update({
      where: { key: "settle_payment" },
      data: { effectKeys: ["effect.issue_invoice", "effect.this_key_does_not_exist"] },
    });
    bustWorkflowCache();
    await expect(settle(failing.id)).rejects.toThrow();

    await prisma.orderTransition.update({
      where: { key: "settle_payment" },
      data: { effectKeys: ["effect.mark_paid", "effect.issue_invoice"] },
    });
    bustWorkflowCache();
    const good = await pendingOrder("ORD-4102");
    await settle(good.id);

    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: good.id },
    });
    expect(document.number).toBe(1);
    expect(document.documentNumber).toMatch(/-000001$/);
  });

  // --- AC4: the issuing moment is DATA --------------------------------------

  it("issues at whatever transition the owner wires it to, with no code change", async () => {
    // Take it off the payment transition and put it on dispatch instead — the
    // change an owner makes when their accountant says the invoice belongs at
    // the point the goods leave.
    await prisma.orderTransition.update({
      where: { key: "settle_payment" },
      data: {
        effectKeys: [
          "effect.settle_wallet_hold",
          "effect.mark_paid",
          "effect.mark_pieces_sold",
          "effect.count_coupon_usage",
        ],
      },
    });
    await prisma.orderTransition.update({
      where: { key: "hand_to_courier" },
      data: { effectKeys: ["effect.snapshot_tracking", "effect.issue_invoice"] },
    });
    bustWorkflowCache();

    const order = await pendingOrder();
    await settle(order.id);
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);

    await transitionOrder(order.id, "handed_to_courier", { kind: "system", reason: "test" }, {});
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(1);
  });

  // --- AC6: an unknown key cannot be wired ----------------------------------

  it("validates the effect key against the registry at save time", () => {
    expect(getOrderEffect("effect.issue_invoice")).toBeDefined();
    expect(getOrderEffect("effect.issue_invoice")?.kind).toBe("effect");
    expect(invalidEffectKeys(["effect.issue_invoice"], "effect")).toEqual([]);
    // In the wrong slot, it is a configuration error rather than a run-time 500.
    expect(invalidEffectKeys(["effect.issue_invoice"], "post")).toEqual(["effect.issue_invoice"]);
    expect(invalidEffectKeys(["effect.issue_invoiec"], "effect")).toEqual(["effect.issue_invoiec"]);
  });

  it("no longer offers the lazy post-effect it replaces", () => {
    // Two mechanisms minting numbers into one series with different rules is
    // the risk the breakdown names; retiring the old key is what stops it.
    expect(getOrderEffect("post.issue_invoice")).toBeUndefined();
    expect(listOrderEffects().map((effect) => effect.key)).not.toContain("post.issue_invoice");
  });

  // --- an order whose snapshot cannot support a document ---------------------

  it("settles the payment anyway when the order's snapshot cannot support an invoice", async () => {
    const order = await pendingOrder();
    // What a pre-M29 T29.14 order looks like.
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: null, taxCents: null },
    });

    await settle(order.id);

    // Money arriving is the fact; the document is downstream of it. Refusing the
    // settlement here would leave a paid customer with an unpaid order, which is
    // strictly worse than an order the backfill's insufficiency report names.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.stateKey).toBe("paid");
    expect(after.paymentStatus).toBe("PAID");
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(0);
  });
});
