import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

/**
 * #132 — a workflow move that says which state it was read in.
 *
 * `expectedState` is the same rule as `version` on the forms (#95): a move
 * made from a picture of the order that is no longer true is refused with 409
 * `common.changed_since_read`, and nothing is written. Without it the move is
 * judged as it always was.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");

let app: FastifyInstance;
let cookie: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  cookie = (await asAdmin(app, ["orders:manage"])).cookie;
});

async function paidOrder() {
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
  return prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "paid", paymentStatus: "PAID", paidAt: new Date(), paidCents: 10000 },
  });
}

const move = (id: string, body: Record<string, unknown>) =>
  app.inject({
    method: "PATCH",
    url: `/admin/orders/${id}/status`,
    headers: { cookie },
    payload: body,
  });
const stateOf = async (id: string) =>
  (await prisma.order.findUniqueOrThrow({ where: { id } })).stateKey;

describe("PATCH /admin/orders/{id}/status — #132: expectedState", () => {
  it("a move from the state the caller read is made", async () => {
    const order = await paidOrder();
    const res = await move(order.id, { status: "handed_to_courier", expectedState: "paid" });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stateOf(order.id)).toBe("handed_to_courier");
  });

  it("🔴 #132: a move from a state the order has left is 409 common.changed_since_read, and writes nothing", async () => {
    const order = await paidOrder();
    const res = await move(order.id, {
      status: "handed_to_courier",
      expectedState: "pending_payment",
    });
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain("changed");
    expect(await stateOf(order.id)).toBe("paid");
    expect(
      await prisma.orderEvent.count({ where: { orderId: order.id, type: "handed_to_courier" } }),
    ).toBe(0);
  });

  it("without expectedState the move is judged as it always was", async () => {
    const order = await paidOrder();
    expect((await move(order.id, { status: "handed_to_courier" })).statusCode).toBe(200);
  });

  it("🔴 #132: two moves from one state, one holding the row: the loser is told the order changed", async () => {
    const order = await paidOrder();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));

    // The first mover holds the row: it has changed the state and not yet
    // committed, so the second finds `paid` on its read and blocks on its claim.
    const winner = prisma.$transaction(async (tx) => {
      await tx.order.update({ where: { id: order.id }, data: { stateKey: "handed_to_courier" } });
      locked();
      await held;
    });
    await lockTaken;

    const loser = move(order.id, { status: "handed_to_courier", expectedState: "paid" });
    await vi.waitFor(async () => {
      const waiting = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND datname = current_database()`;
      expect(Number(waiting[0]!.n)).toBeGreaterThan(0);
    });
    release();
    await winner;

    const res = await loser;
    expect(res.statusCode).toBe(409);
    expect(res.body).toContain("changed");
    expect(await stateOf(order.id)).toBe("handed_to_courier");
    expect(
      await prisma.orderEvent.count({ where: { orderId: order.id, type: "handed_to_courier" } }),
    ).toBe(0);
  });
});
