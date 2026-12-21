import { composeFirstParty } from "../helpers/composition.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { rootReach } = await import("../helpers/access.js");
const { runDueOrderCloses, SWEEP_ACTOR } =
  await import("../../src/services/order/order-close-sweep.service.js");
const { getOrderCloseAfterDays, ORDER_CLOSE_AFTER_DAYS_KEY } =
  await import("../../src/services/commerce/commerce-settings.js");
const { commerceSettings } = await import("../../src/services/settings/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { closeOrder } = await import("../../src/services/order/order-close.service.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");

// An order's creation states a domain event, which is read from the composed units (M76 T76.3): this
// file builds no app.
await composeFirstParty();

/**
 * The automatic close sweep (#278, M50 T50.5b).
 *
 * The owner's decision was manual close PLUS this, and the second half is not
 * optional: without it nobody closes anything and the boundary exists on paper.
 *
 * 🔴 THE DANGEROUS FAILURE IS A BAD WINDOW READ AS ZERO.
 *
 * Every other misconfiguration here costs a delay. A window that parsed as zero
 * would close every finished order in the shop on the next run, and undoing
 * that needs a supervisory capability and a written reason on each one. So
 * unset, zero, negative and unparseable are four separate cases below, and all
 * four mean manual-only.
 *
 * 🔴 AND EVERY ASSERTION NAMES ITS OWN ORDERS.
 *
 * `orders` is written by plenty of things and a global count is the wrong
 * instrument for "this was left alone". Each case reads back the specific rows
 * it created.
 */
describe("the order close sweep (#278)", () => {
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  async function setWindow(value: unknown) {
    await prisma.setting.upsert({
      where: { key: ORDER_CLOSE_AFTER_DAYS_KEY },
      update: { value: value as never },
      create: {
        key: ORDER_CLOSE_AFTER_DAYS_KEY,
        group: "commerce",
        label: "Close finished orders after (days)",
        type: "NUMBER",
        value: value as never,
      },
    });
  }

  /** A finished order whose terminal event happened `daysAgo` days ago. */
  async function finishedOrder(stateKey: string, daysAgo: number) {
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
      lines: [{ productEntryId: null, title: "Bag", reference: `S-${seq}`, unitPriceCents: 10000 }],
    });
    const at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
    await prisma.orderEvent.create({
      data: { orderId: order.id, type: stateKey, message: "Finished.", createdAt: at },
    });
    // `updatedAt` is bumped by this write, so it is pushed back too — otherwise
    // the fallback would mask whether the sweep read the EVENT at all.
    await prisma.$executeRaw`UPDATE "orders" SET "state_key" = ${stateKey}, "updated_at" = ${at} WHERE "id" = ${order.id}`;
    return order;
  }

  const closureOf = (orderId: string) =>
    prisma.order
      .findUniqueOrThrow({ where: { id: orderId } })
      .then((o) => ({ closedAt: o.closedAt, by: o.closedByAdminId }));

  it("🔴 F-508: a reopen starts the window again, and the window still ends", async () => {
    await setWindow(30);
    const [fresh, old] = [
      await finishedOrder("delivered", 400),
      await finishedOrder("delivered", 400),
    ];
    for (const [order, daysAgo] of [
      [fresh, 1],
      [old, 31],
    ] as const) {
      const at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
      await prisma.orderReopen.create({
        data: {
          orderId: order.id,
          actorId: "admin-1",
          reason: "The address on file is wrong.",
          closedAt: at,
          createdAt: at,
        },
      });
    }

    expect(await runDueOrderCloses()).toMatchObject({ closed: 1, failed: 0 });
    expect((await closureOf(fresh.id)).closedAt, "closed a day after it was reopened").toBeNull();
    expect((await closureOf(old.id)).by).toBe(SWEEP_ACTOR);
  });

  // --- AC1, AC2, AC3: the window ---------------------------------------------

  it("sweeps nothing on an instance that has never set the window (D50.18)", async () => {
    // The upgrade case, and the one that would have been expensive. Falling
    // back to the recommended 90 would arm this sweep on every instance that
    // deploys into the setting, and the first nightly run would freeze every
    // finished order older than three months — on live books, for a shop that
    // never asked, reversible only by a supervisory capability and a written
    // reason on each order.
    //
    // The database here is exactly that instance: orders, and no setting row.
    const order = await finishedOrder("delivered", 400);
    expect(
      await prisma.setting.findUnique({ where: { key: ORDER_CLOSE_AFTER_DAYS_KEY } }),
    ).toBeNull();

    expect(await getOrderCloseAfterDays()).toBeNull();
    expect(await runDueOrderCloses()).toMatchObject({ closed: 0, skippedBecause: "manual_only" });
    expect((await closureOf(order.id)).closedAt).toBeNull();
    // 11.7 s of the 15 s default on the runner (pipeline 8101): it gets 60 s.
  }, 60_000);

  it("still sweeps nothing after the seed has run, because the seed writes no value", async () => {
    // The other half, and the one the mechanism actually turns on: the seed
    // upserts, so it DOES insert this row into an instance that predates it.
    // The row it inserts must therefore be empty — an operator sees the field,
    // sees it is unset, and reads the recommendation in its label.
    const order = await finishedOrder("delivered", 400);
    await syncReference(commerceSettings);

    const row = await prisma.setting.findUniqueOrThrow({
      where: { key: ORDER_CLOSE_AFTER_DAYS_KEY },
    });
    expect(row.value).toBeNull();
    expect(row.label).toContain("90 recommended");

    expect(await getOrderCloseAfterDays()).toBeNull();
    expect(await runDueOrderCloses()).toMatchObject({ closed: 0, skippedBecause: "manual_only" });
    expect((await closureOf(order.id)).closedAt).toBeNull();
  });

  it.each([
    ["zero", 0],
    ["negative", -30],
    ["not a number", "soon"],
    ["null", null],
  ])("treats a %s window as manual-only rather than throwing", async (_label, value) => {
    await setWindow(value);
    expect(await getOrderCloseAfterDays()).toBeNull();

    // The order is old enough for any sane window, which is what makes this
    // the dangerous case: a bad value read as "zero days elapsed" closes it.
    const order = await finishedOrder("delivered", 400);
    const result = await runDueOrderCloses();

    expect(result).toMatchObject({ closed: 0, skippedBecause: "manual_only" });
    expect((await closureOf(order.id)).closedAt).toBeNull();
  });

  it("still closes by hand while the window says manual-only", async () => {
    // AC 2's other half. Manual-only must mean "the sweep does nothing", never
    // "closing is switched off".
    await setWindow(0);
    const order = await finishedOrder("delivered", 400);
    await closeOrder(order.id, "admin-1", rootReach());
    expect((await closureOf(order.id)).closedAt).not.toBeNull();
  });

  // --- AC4, AC5: the boundary --------------------------------------------

  it("closes a finished order past the window, and records the system actor", async () => {
    await setWindow(30);
    const order = await finishedOrder("delivered", 31);

    expect(await runDueOrderCloses()).toMatchObject({ closed: 1, failed: 0 });
    const closure = await closureOf(order.id);
    expect(closure.closedAt).not.toBeNull();
    // AC 4: an actor, never a null. "Who closed this" must have an answer even
    // when the answer is nobody.
    expect(closure.by).toBe(SWEEP_ACTOR);
  });

  it("leaves a finished order inside the window alone", async () => {
    await setWindow(30);
    const inside = await finishedOrder("delivered", 29);
    const outside = await finishedOrder("delivered", 31);

    expect(await runDueOrderCloses()).toMatchObject({ closed: 1 });
    // Asserted over these two rows, not over a count: the one that qualified
    // closed and the one that did not is untouched. A count of 1 would also be
    // satisfied by closing the wrong one.
    expect((await closureOf(inside.id)).closedAt).toBeNull();
    expect((await closureOf(outside.id)).closedAt).not.toBeNull();
  });

  it("measures from the terminal transition, not from when the order was created", async () => {
    // The case the risk note names: an order created six months ago and
    // delivered yesterday, after a dispute. By `createdAt` it is ancient; as an
    // accounting fact it is one day old, and closing it would freeze a period
    // it has only just entered.
    await setWindow(30);
    const order = await finishedOrder("delivered", 1);
    await prisma.$executeRaw`UPDATE "orders" SET "created_at" = NOW() - INTERVAL '180 days' WHERE "id" = ${order.id}`;

    expect(await runDueOrderCloses()).toMatchObject({ closed: 0 });
    expect((await closureOf(order.id)).closedAt).toBeNull();
  });

  // --- AC6, AC7, AC8: what it must never touch ------------------------------

  it("does not touch an order that is already closed, and writes no second closure", async () => {
    await setWindow(30);
    const order = await finishedOrder("delivered", 100);
    await closeOrder(order.id, "admin-1", rootReach());
    const before = await closureOf(order.id);

    expect(await runDueOrderCloses()).toMatchObject({ closed: 0 });
    // Byte-identical, including the actor: a second closure would overwrite
    // `closedByAdminId` with the sweep and erase who actually did it.
    expect(await closureOf(order.id)).toEqual(before);
  });

  it("never closes a non-terminal order, however old", async () => {
    await setWindow(30);
    const order = await finishedOrder("paid", 500);

    expect(await runDueOrderCloses()).toMatchObject({ closed: 0 });
    expect((await closureOf(order.id)).closedAt).toBeNull();
  });

  it.each(["cancelled", "refunded"])(
    "closes a %s order too — terminal is terminal",
    async (key) => {
      await setWindow(30);
      const order = await finishedOrder(key, 100);
      expect(await runDueOrderCloses()).toMatchObject({ closed: 1 });
      expect((await closureOf(order.id)).closedAt).not.toBeNull();
    },
  );

  it("falls back to updatedAt when there is no terminal event, and only ever delays", async () => {
    // An order moved before the workflow recorded events, or seeded directly.
    // `updatedAt` is never EARLIER than the transition, so the fallback can only
    // postpone a close — which is the safe direction, because an operator can
    // always close by hand and nobody can un-freeze a period without a reason.
    await setWindow(30);
    const order = await finishedOrder("delivered", 100);
    await prisma.orderEvent.deleteMany({ where: { orderId: order.id } });

    // Still closes, because `updatedAt` was pushed back with the event.
    expect(await runDueOrderCloses()).toMatchObject({ closed: 1 });

    // And the other direction: an order whose row was touched recently is held
    // back even though its terminal event is old, because the fallback cannot
    // tell a late edit from a late transition.
    const touched = await finishedOrder("delivered", 100);
    await prisma.orderEvent.deleteMany({ where: { orderId: touched.id } });
    await prisma.order.update({
      where: { id: touched.id },
      data: { deliveryRequest: "leave with the neighbour" },
    });
    expect(await runDueOrderCloses()).toMatchObject({ closed: 0 });
    expect((await closureOf(touched.id)).closedAt).toBeNull();
  });

  it("records the automatic closure in the audit log, with no actor", async () => {
    // The manual close is audited by its ROUTE, and the sweep has no route.
    // Without this, an automatic close would be answerable only from the
    // order's own `closedByAdminId` — which a later reopen nulls, taking the
    // only record that the closure ever happened with it.
    await setWindow(30);
    const order = await finishedOrder("delivered", 100);
    await runDueOrderCloses();

    const entries = await prisma.auditLog.findMany({
      where: { targetType: "order", targetId: order.id },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "order.close",
      // Time closed this order, not a person.
      actorId: null,
      metadata: { automatic: true, windowDays: 30 },
    });

    // And it survives the reopen that erases the order's own columns.
    const { reopenOrder } = await import("../../src/services/order/order-close.service.js");
    await reopenOrder(order.id, "admin-1", "restating the quarter", rootReach());
    expect((await closureOf(order.id)).closedAt).toBeNull();
    expect(
      await prisma.auditLog.count({ where: { targetId: order.id, action: "order.close" } }),
    ).toBe(1);
  });

  // --- AC10: no customer notification, as a decision rather than an omission -

  it("tells the customer nothing", async () => {
    // An automatic close is an internal accounting act with nothing for the
    // customer to do. Telling somebody their finished order is now "closed"
    // would be noise about a word that means nothing to them — and it would
    // arrive months after the thing they actually cared about.
    await setWindow(30);
    await finishedOrder("delivered", 100);

    expect(await runDueOrderCloses()).toMatchObject({ closed: 1 });
    expect(mockNotify.notify).not.toHaveBeenCalled();
    expect(mockQueues.transactionalEmailQueue.add).not.toHaveBeenCalled();
  });

  it("run twice over the same due order produces exactly one closure", async () => {
    await setWindow(30);
    const order = await finishedOrder("delivered", 100);

    const first = await runDueOrderCloses();
    const closure = await closureOf(order.id);
    const second = await runDueOrderCloses();

    expect(first).toMatchObject({ closed: 1 });
    // Idempotence from the state itself, not a dedupe key: the first close
    // moves the order out of the sweep's set.
    expect(second).toMatchObject({ closed: 0, failed: 0 });
    expect(await closureOf(order.id)).toEqual(closure);
    expect(await prisma.orderReopen.count({ where: { orderId: order.id } })).toBe(0);
  });
});
