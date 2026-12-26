import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { runDueAutoTransitions } =
  await import("../../src/services/order/workflow/auto-transition.service.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { defineOrderEffectForTest } =
  await import("../../src/services/order/workflow/effect-registry.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

await composeFirstParty();

/** F-512: the timed sweep does not starve on orders whose guard refuses. */
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

let seq = 0;
async function pendingOrder(email: string, minutesOld: number) {
  seq += 1;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email,
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `A-${seq}`, unitPriceCents: 10000 }],
  });
  await prisma.$executeRaw`UPDATE "orders" SET "updated_at" = ${new Date(Date.now() - minutesOld * 60_000)} WHERE "id" = ${order.id}`;
  return order;
}

describe("the timed order sweep — F-512: refused orders do not hide the rest", () => {
  it("🔴 50 orders whose guard refuses, and one due order behind them, still moves the due one", async () => {
    defineOrderEffectForTest({
      key: "guard.refuse_marked",
      kind: "guard",
      description: "Refuses an order that belongs to a marked customer.",
      run: (ctx) =>
        Promise.resolve(
          ctx.order.email?.startsWith("refuse")
            ? { ok: false, reasonKey: "order.transition_refused" }
            : { ok: true },
        ),
    });
    await prisma.orderTransition.update({
      where: { key: "cancel_unpaid" },
      data: {
        autoAfterMinutes: 30,
        guardKeys: ["guard.refuse_marked"],
        effectKeys: [],
        preEffectKeys: [],
        postEffectKeys: [],
      },
    });
    bustWorkflowCache();

    // 50 refusing orders, older than the due one: they are first in line, every run.
    for (let i = 0; i < 50; i++) await pendingOrder(`refuse-${i}@x.com`, 600 + i);
    const due = await pendingOrder("ok@x.com", 120);

    const result = await runDueAutoTransitions();

    expect(result).toMatchObject({ moved: 1, failed: 50 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: due.id } })).stateKey).toBe(
      "cancelled",
    );
  });
});
