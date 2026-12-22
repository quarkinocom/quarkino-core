import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { requestWithdrawal, cancelMyOrder } =
  await import("../../src/services/order/order-cancel.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * The withdrawal endpoint, now raising a claim (M40 T40.1f).
 *
 * The whole point is that nothing an existing consumer reads has moved. The
 * storefront renders `withdrawal.deadline` and `withdrawal.notes`, and the
 * refusal carries `days` — a contract test rather than a hope.
 */
describe("withdrawal becomes a claim (M40 T40.1f)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    await seedClaimWorkflowForTest();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function delivered(number: string, deliveredOn = new Date()) {
    const user = await prisma.user.create({ data: { email: `${number}@example.test` } });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        { title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 },
        { title: "Scarf", unitPriceMinor: 61_00, netMinor: 50_00, taxMinor: 11_00 },
      ],
    });
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "delivered" } });
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: "delivered", createdAt: deliveredOn },
    });
    return { user, order: (await findOrderById(order.id))! };
  }

  it("🔴 F-642: the notes come from the message catalogue in the order's language, worded for any shop", async () => {
    const { user, order } = await delivered("ORD-H642");
    const en = (await requestWithdrawal(user.id, order.id, null)).withdrawal.notes;
    // The notes named a provenance seal, an "unworn" piece and an authenticity guarantee: one
    // shop's trade, written into the core.
    for (const note of en) {
      expect(note).not.toMatch(/provenance|piece|authenticity|unworn|atelier/i);
    }

    const { user: other, order: persian } = await delivered("ORD-H643");
    await prisma.order.update({ where: { id: persian.id }, data: { locale: "fa" } });
    const fa = (await requestWithdrawal(other.id, persian.id, null)).withdrawal.notes;
    expect(fa).toHaveLength(3);
    expect(fa).not.toEqual(en);
    expect(fa.join(" ")).toMatch(/[\u0600-\u06FF]/);
  });

  // --- AC1: the response is still valid for existing consumers --------------

  it("creates a claim and returns the shape the storefront already reads", async () => {
    const { user, order } = await delivered("ORD-H001");

    const result = await requestWithdrawal(user.id, order.id, "Too large");

    expect(Object.keys(result).sort()).toEqual(["order", "withdrawal"]);
    expect(Object.keys(result.withdrawal).sort()).toEqual(["deadline", "notes"]);
    expect(result.withdrawal.notes).toHaveLength(3);
    expect(new Date(result.withdrawal.deadline).getTime()).toBeGreaterThan(Date.now());
    expect(result.order.id).toBe(order.id);

    // …and there is a real record behind it now, for every line.
    const claims = await prisma.claim.findMany({ include: { items: true } });
    expect(claims).toHaveLength(1);
    expect(claims[0]!.reasonKey).toBe("withdrawal");
    expect(claims[0]!.note).toBe("Too large");
    expect(claims[0]!.items).toHaveLength(2);
  });

  it("returns the deadline the CLAIM was accepted under, not one recomputed at read time", async () => {
    const deliveredOn = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const { user, order } = await delivered("ORD-H002", deliveredOn);

    const result = await requestWithdrawal(user.id, order.id);
    const claim = await prisma.claim.findFirstOrThrow({});

    expect(result.withdrawal.deadline).toBe(claim.deadlineAt!.toISOString());
    // Fourteen days from DELIVERY, which is what the constant meant.
    expect(claim.deadlineAt!.getTime()).toBe(deliveredOn.getTime() + 14 * 24 * 60 * 60 * 1000);
  });

  // --- AC2: the refusal keeps its key and its parameter ---------------------

  it("refuses outside the window with the same keyed error and the same days parameter", async () => {
    const longAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const { user, order } = await delivered("ORD-H003", longAgo);

    await expect(requestWithdrawal(user.id, order.id)).rejects.toMatchObject({
      // The storefront depends on `days` being a parameter it can render.
      messageKey: "claim.window_closed",
      messageParams: { days: 14 },
    });
    expect(await prisma.claim.count()).toBe(0);
  });

  it("refuses before delivery, with its own key", async () => {
    const user = await prisma.user.create({ data: { email: "h004@example.test" } });
    const order = await makeFiscalOrder({
      number: "ORD-H004",
      userId: user.id,
      email: "h004@example.test",
      lines: [{ title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    await expect(requestWithdrawal(user.id, order.id)).rejects.toMatchObject({
      messageKey: "claim.not_delivered",
    });
  });

  // --- AC5: one claim, not a claim plus a legacy event ---------------------

  it("creates exactly one record, not a claim plus an event that later diverge", async () => {
    const { user, order } = await delivered("ORD-H005");
    await requestWithdrawal(user.id, order.id);

    expect(await prisma.claim.count()).toBe(1);
    // The `withdrawal_requested` event is gone with the code that wrote it: two
    // records of the same intent is how a support team learns to distrust the
    // system.
    expect(
      await prisma.orderEvent.count({
        where: { orderId: order.id, type: "withdrawal_requested" },
      }),
    ).toBe(0);
  });

  // --- AC3: cancellation is untouched ---------------------------------------

  it("leaves cancellation of an undelivered order exactly as it was", async () => {
    const user = await prisma.user.create({ data: { email: "h006@example.test" } });
    const order = await makeFiscalOrder({
      number: "ORD-H006",
      userId: user.id,
      email: "h006@example.test",
      lines: [{ title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { stateKey: "pending_payment", paymentStatus: "PENDING", paidAt: null },
    });

    const cancelled = await cancelMyOrder(user.id, order.id, { confirm: true });

    expect(cancelled.status).toBe("cancelled");
    // A cancellation before dispatch has no goods coming back and no
    // inspection. Forcing it through a return workflow would make the common
    // case worse, so it deliberately raises NO claim.
    expect(await prisma.claim.count()).toBe(0);
  });

  it("is a 404 on another customer's order, as it always was", async () => {
    const { order } = await delivered("ORD-H007");
    const other = await prisma.user.create({ data: { email: "other@example.test" } });
    await expect(requestWithdrawal(other.id, order.id)).rejects.toMatchObject({
      messageKey: "order.not_found",
    });
  });
});
