import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { runDueOrderCloses } = await import("../../src/services/order/order-close-sweep.service.js");
const { ORDER_CLOSE_AFTER_DAYS_KEY } =
  await import("../../src/services/commerce/commerce-settings.js");
const { closeOrder } = await import("../../src/services/order/order-close.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

await composeFirstParty();

/** Round 2 of closing an order (F-510). */
let seq = 0;

beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

async function finishedOrder(daysAgo: number, createdAt?: Date) {
  seq += 1;
  const order = await createOrder({
    organizationId: ROOT_ORGANIZATION_ID,
    userId: null,
    email: "buyer@example.com",
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `R-${seq}`, unitPriceCents: 10000 }],
  });
  const at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  await prisma.orderEvent.create({
    data: { orderId: order.id, type: "delivered", message: "Finished.", createdAt: at },
  });
  await prisma.$executeRaw`UPDATE "orders" SET "state_key" = 'delivered', "updated_at" = ${at}, "created_at" = ${createdAt ?? at} WHERE "id" = ${order.id}`;
  return order;
}

const reach = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" } as const;

describe("closeOrder — F-510: the close is claimed", () => {
  it("🔴 two closes at once: one stamps the order, the other answers 409 and does not overwrite", async () => {
    const order = await finishedOrder(5);
    let outcomes!: PromiseSettledResult<unknown>[];
    // Hold the row so both closes have read it open and both wait at the write.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "orders" WHERE id = ${order.id} FOR UPDATE`;
        const first = closeOrder(order.id, "admin-first", reach);
        const second = closeOrder(order.id, "admin-second", reach);
        outcomes = [] as never;
        const both = Promise.allSettled([first, second]);
        await vi.waitFor(
          async () => {
            const waiting = await prisma.$queryRaw<{ n: number }[]>`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`;
            expect(waiting[0]?.n, "both closes should wait for the row").toBe(2);
          },
          { timeout: 5000, interval: 20 },
        );
        // Released when this transaction ends; collect after.
        void both.then((r) => (outcomes = r));
      },
      { timeout: 10_000 },
    );
    await vi.waitFor(() => expect(outcomes.length).toBe(2), { timeout: 5000 });
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected") as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({
      statusCode: 409,
      messageKey: "order_close.already_closed",
    });
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(["admin-first", "admin-second"]).toContain(row.closedByAdminId);
  });
});
