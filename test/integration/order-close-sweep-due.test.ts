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

/** Round 2 of the close sweep (F-509). */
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

describe("the order close sweep — F-509: the due ones are reached", () => {
  it("🔴 201 not-yet-due orders created first do not hide an order that is due", async () => {
    await prisma.setting.create({
      data: {
        key: ORDER_CLOSE_AFTER_DAYS_KEY,
        group: "commerce",
        label: "Close finished orders after (days)",
        type: "NUMBER",
        value: 30 as never,
      },
    });
    const early = new Date("2020-01-01T00:00:00Z");
    // 201 orders created long ago that finished yesterday: not due, and first in line.
    for (let i = 0; i < 201; i++) await finishedOrder(1, new Date(early.getTime() + i * 1000));
    const due = await finishedOrder(400, new Date(early.getTime() + 10_000_000));

    expect(await runDueOrderCloses()).toMatchObject({ closed: 1, failed: 0 });
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: due.id } })).closedAt,
    ).not.toBeNull();
  });
});
