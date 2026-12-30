import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { rootReach } = await import("../helpers/access.js");
const { createOrder } = await import("../../src/repositories/order/order.repository.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { settlementOf } = await import("../../src/services/order/order-settlement.js");
const { orderEditPolicy, addLineToOrder, removeLineFromOrder, setOrderAddress } =
  await import("../../src/services/order/order-edit.service.js");

/**
 * M39 T39.1j — changing an order after it was placed.
 *
 * Real orders change: a forgotten piece, a wrong address, an agreed extra. What
 * makes this an accounting liability rather than a feature is the temptation to
 * let an edit move money, so most of what is tested here is what an edit must
 * NOT do on its own.
 */
describe("editing a placed order (M39 T39.1j)", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  let nextSlug = 0;

  /** A real catalogue entry, because an order line points at one. */
  async function makeEntry(availability = "in_stock"): Promise<string> {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: 5000, availability },
      },
    });
    return entry.id;
  }

  /** `createOrder` does not take a payment status; it is set afterwards. */
  async function settle(orderId: string, data: Record<string, unknown> = {}) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        paymentStatus: "PAID",
        paidCents: 100000,
        paidAt: new Date(),
        stateKey: "paid",
        ...data,
      },
    });
  }

  function makeOrder(overrides: Record<string, unknown> = {}) {
    return createOrder({
      organizationId: ROOT_ORGANIZATION_ID,
      userId: null,
      email: "buyer@x.com",
      subtotalCents: 100000,
      discountCents: 0,
      shippingCents: 0,
      totalCents: 100000,
      netCents: 100000,
      vatCents: 0,
      shippingVatInclusive: true,
      giftPackaging: false,
      deliveryType: "HOME_DELIVERY",
      lines: [
        { title: "Bag", reference: "REF-1", unitPriceCents: 100000 },
        { title: "Strap", reference: "REF-2", unitPriceCents: 0 },
      ],
      ...overrides,
    });
  }

  const addLine = async (orderId: string, body: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: `/admin/orders/${orderId}/lines`,
      headers: H(),
      payload: {
        productEntryId: await makeEntry(),
        title: "Restoration",
        unitPriceCents: 25000,
        kind: "SERVICE",
        ...body,
      },
    });

  const policyOf = (orderId: string) =>
    app.inject({ method: "GET", url: `/admin/orders/${orderId}/edit-policy`, headers: H() });

  it("AC1 — an unpaid order may be edited, and the totals follow", async () => {
    const order = await makeOrder();
    const res = await addLine(order.id);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const row = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    expect(row.lines).toHaveLength(3);
    expect(row.totalCents).toBe(125000);
    expect(row.subtotalCents).toBe(125000);
    // Nothing has been paid, so the whole thing is owed — and nothing was
    // collected by the edit.
    expect(res.json().settlement).toMatchObject({ owedCents: 125000, refundableCents: 0 });
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("AC2 — an edit that raises the total on a PAID order records what is owed", async () => {
    const order = await makeOrder();
    await settle(order.id);

    const res = await addLine(order.id, { unitPriceCents: 30000 });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    expect(res.json().settlement).toMatchObject({ owedCents: 30000, refundableCents: 0 });

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // It does NOT read as fully paid any more — but nothing was charged.
    expect(row.paidCents).toBe(100000);
    expect(row.totalCents).toBe(130000);
    expect(await prisma.paymentTransaction.count()).toBe(0);
  });

  it("AC3 — an edit that lowers it records what is refundable, and refunds nothing", async () => {
    const order = await makeOrder();
    await settle(order.id);
    const line = (
      await prisma.orderLine.findFirstOrThrow({
        where: { orderId: order.id, title: "Bag" },
      })
    ).id;

    const res = await app.inject({
      method: "DELETE",
      url: `/admin/orders/${order.id}/lines/${line}`,
      headers: H(),
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    expect(res.json().settlement).toMatchObject({ owedCents: 0, refundableCents: 100000 });

    // No refund was issued. Recording what is owed back and actually sending it
    // are different acts, and only one of them happened.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.refundedCents).toBe(0);
    expect(row.paymentStatus).toBe("PAID");
    expect(await prisma.paymentTransaction.count({ where: { direction: "OUT" } })).toBe(0);
  });

  it("AC4 — a fulfilled order's lines are frozen, with a keyed reason", async () => {
    const order = await makeOrder();
    await settle(order.id, { stateKey: "shipped" });

    const res = await addLine(order.id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toBeTruthy();

    const policy = await policyOf(order.id);
    expect(policy.json().policy).toMatchObject({ mayEditLines: false, mayEditAddress: false });
  });

  it("AC5 — an invoiced order refuses a total-changing edit, explicitly", async () => {
    const order = await makeOrder();
    await settle(order.id, { invoiceNumber: "INV-2026-000001" });

    // The POLICY says so up front, so a panel can grey the button rather than
    // letting an operator compose a change and meet a 409 at the end of it.
    expect((await policyOf(order.id)).json().policy.amountChangesRefusedBecause).toBeTruthy();

    const res = await addLine(order.id);
    expect(res.statusCode).toBe(409);
    // A blocked operator is better than an invoice that no longer matches its
    // order. The credit-note path is M40's.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).totalCents).toBe(
      100000,
    );

    // …but an ADDRESS correction still works: it changes no money, so the
    // invoice is unaffected.
    const address = await app.inject({
      method: "PUT",
      url: `/admin/orders/${order.id}/address`,
      headers: H(),
      payload: {
        address: { address1: "Via Nuova 9", city: "Rome", zip: "00100", countryCode: "IT" },
      },
    });
    expect([address.statusCode, address.body]).toEqual([200, address.body]);
  });

  it("AC6 — every edit notifies the customer, and a suppressed order tells nobody", async () => {
    const order = await makeOrder();
    mockNotify.notify.mockClear();
    await addLine(order.id);
    expect(mockNotify.notify.mock.calls.map((call) => call[0])).toContain("order.edited");

    const quiet = await makeOrder({ email: "quiet@x.com" });
    await prisma.order.update({
      where: { id: quiet.id },
      data: { notificationsSuppressed: true, suppressionReason: "Agreed on the call." },
    });
    mockNotify.notify.mockClear();
    await addLine(quiet.id);
    expect(mockNotify.notify).not.toHaveBeenCalled();
  });

  it("AC6 — the audit row carries the field-level diff and what it left owing", async () => {
    const order = await makeOrder();
    await settle(order.id);
    await addLine(order.id, { unitPriceCents: 15000 });

    const rows = await prisma.auditLog.findMany({ where: { action: "order.edited" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.metadata).toMatchObject({
      change: "line_added",
      totalBeforeCents: 100000,
      totalAfterCents: 115000,
      owedCents: 15000,
      refundableCents: 0,
    });
  });

  it("AC7 — a line added to a stock-committed order is taken off the shelf", async () => {
    const entryId = await makeEntry();
    const order = await makeOrder();
    // `paid` is a stock-committed state in the seeded workflow.
    await settle(order.id);

    const res = await addLine(order.id, {
      productEntryId: entryId,
      title: "Clasp",
      unitPriceCents: 5000,
      kind: "PHYSICAL",
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const after = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    expect((after.data as { availability?: string }).availability).toBe("sold");
    // Through the same movement path a settled order uses, so the ledger says so.
    const movements = await prisma.stockMovement.count();
    expect(movements).toBeGreaterThan(0);
  });

  it("🔴 a line whose piece cannot be returned is not taken off, and taking it off again works", async () => {
    const order = await makeOrder();
    await settle(order.id);
    const entryId = await makeEntry();
    const added = await addLine(order.id, { productEntryId: entryId, kind: "PHYSICAL" });
    expect(added.statusCode, added.body).toBe(201);
    const line = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: order.id, productEntryId: entryId },
    });
    const total = async () =>
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).totalCents;
    const before = await total();
    const availability = async () =>
      ((await prisma.entry.findUniqueOrThrow({ where: { id: entryId } })).data as never)[
        "availability"
      ];
    expect(await availability()).toBe("sold");
    const remove = () =>
      app.inject({
        method: "DELETE",
        url: `/admin/orders/${order.id}/lines/${line.id}`,
        headers: H(),
      });

    // The shelf's write fails, as a lost connection or a deadlock would make it.
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION refuse_return() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no return'; END $$`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER refuse_return BEFORE UPDATE ON "reservations" FOR EACH ROW EXECUTE FUNCTION refuse_return()`,
    );
    try {
      expect((await remove()).statusCode).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER refuse_return ON "reservations"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION refuse_return()`);
    }
    // Nothing half done: the line, the money and the piece are as they were.
    expect(await prisma.orderLine.count({ where: { id: line.id } })).toBe(1);
    expect(await total()).toBe(before);
    expect(await availability()).toBe("sold");

    expect((await remove()).statusCode).toBe(200);
    expect(await prisma.orderLine.count({ where: { id: line.id } })).toBe(0);
    expect(await availability()).toBe("in_stock");
  });

  it("AC8 — the policy follows a state's FLAGS, proved on a state invented here", async () => {
    // ⚠️ This is the structural AC. A switch on `stateKey` passes every test
    // above and silently has no opinion about a state a SHOP invents — so the
    // proof is a state that did not exist when the policy was written.
    await prisma.orderState.create({
      data: {
        key: "awaiting_collection",
        name: "Awaiting collection",
        category: "PROCESSING",
        sortOrder: 45,
        paid: true,
        fulfilled: false,
        stockCommitted: true,
        customerVisible: true,
      },
    });
    await prisma.orderTransition.create({
      data: {
        key: "await_collection",
        label: "Awaiting collection",
        fromKey: "paid",
        toKey: "awaiting_collection",
      },
    });
    bustWorkflowCache();

    const order = await makeOrder();
    await settle(order.id, { stateKey: "awaiting_collection" });

    const res = await policyOf(order.id);
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    // Not fulfilled → lines editable. Paid → amount changes need settling.
    // Stock committed → stock follows. Nothing in the code knows this key.
    expect(res.json().policy).toMatchObject({
      mayEditLines: true,
      mayEditAddress: true,
      amountChangesNeedSettlement: true,
      stockFollows: true,
      refusedBecause: null,
    });

    // …and flip ONE flag: the policy follows it, with no code change.
    await prisma.orderState.update({
      where: { key: "awaiting_collection" },
      data: { fulfilled: true },
    });
    bustWorkflowCache();
    expect((await policyOf(order.id)).json().policy).toMatchObject({
      mayEditLines: false,
      mayEditAddress: false,
    });
  });

  it("a terminal state, and a state the workflow forgot, are both uneditable", async () => {
    const cancelled = await makeOrder();
    await prisma.order.update({ where: { id: cancelled.id }, data: { stateKey: "cancelled" } });
    expect((await policyOf(cancelled.id)).json().policy.refusedBecause).toBeTruthy();
    expect((await addLine(cancelled.id)).statusCode).toBe(409);

    const orphaned = await makeOrder();
    await prisma.order.update({
      where: { id: orphaned.id },
      data: { stateKey: "a_state_nobody_kept" },
    });
    // The flags that would decide are gone, and guessing would be worse than
    // refusing.
    expect((await policyOf(orphaned.id)).json().policy.refusedBecause).toBeTruthy();
  });

  it("the settlement is pure arithmetic over the order's own figures", async () => {
    // Both numbers are DERIVED. There is no column either could be written to,
    // which is what makes "no edit moves money implicitly" a property of the
    // shape rather than a rule somebody has to keep following.
    expect(settlementOf({ totalCents: 1000, walletAppliedCents: 0, paidCents: 0 })).toEqual({
      owedCents: 1000,
      refundableCents: 0,
    });
    expect(settlementOf({ totalCents: 1000, walletAppliedCents: 200, paidCents: 800 })).toEqual({
      owedCents: 0,
      refundableCents: 0,
    });
    expect(settlementOf({ totalCents: 500, walletAppliedCents: 0, paidCents: 800 })).toEqual({
      owedCents: 0,
      refundableCents: 300,
    });
  });

  it("the policy is a pure function of the flags and the invoice", async () => {
    const state = {
      key: "anything",
      name: "Anything",
      nameKey: null,
      category: "PROCESSING" as const,
      isInitial: false,
      isTerminal: false,
      isEntry: false,
      sortOrder: 0,
      paid: true,
      fulfilled: false,
      stockCommitted: true,
      customerVisible: true,
    };
    expect(orderEditPolicy(state, { invoiced: false, closedAt: null })).toMatchObject({
      mayEditLines: true,
      amountChangesNeedSettlement: true,
      stockFollows: true,
    });
    expect(
      orderEditPolicy({ ...state, fulfilled: true }, { invoiced: false, closedAt: null }),
    ).toMatchObject({
      mayEditLines: false,
    });
    expect(orderEditPolicy(null, { invoiced: false, closedAt: null }).refusedBecause).toBeTruthy();
  });

  // --- #756: an operator's edit leaves a record ------------------------------

  /** `field → { from, to }` for the newest change record on this order. */
  async function lastOrderChange(orderId: string) {
    const records = await prisma.changeRecord.findMany({
      where: { targetType: "order", targetId: orderId },
      orderBy: { occurredAt: "asc" },
      include: { fields: true },
    });
    const last = records[records.length - 1];
    return Object.fromEntries(
      (last?.fields ?? []).map((f) => [f.field, { from: f.oldValue, to: f.newValue }]),
    ) as Record<string, { from: unknown; to: unknown } | undefined>;
  }

  it("🔴 records the money an added and a removed line moved", async () => {
    // What the registry says an order's history is FOR: "`order_events` records
    // what the WORKFLOW did; this records what somebody edited." Adding a line
    // to a placed order changes its total, and "the total used to be 128000" is
    // not a transition — it left no trace anywhere before this.
    const order = await makeOrder();
    const before = order.totalCents;

    await addLineToOrder(
      order.id,
      {
        productEntryId: await makeEntry(),
        title: "Courier surcharge",
        unitPriceCents: 5_000,
        quantity: 1,
        kind: "SERVICE",
      },
      rootReach(),
      { capabilities: new Set(["order_discounts:manage"]) },
    );

    const added = await lastOrderChange(order.id);
    expect(added.totalCents, "adding a line recorded no money change").toBeDefined();
    expect(Number(added.totalCents!.from)).toBe(before);
    expect(Number(added.totalCents!.to)).toBe(before + 5_000);

    const grown = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      include: { lines: true },
    });
    const line = grown.lines.find((l) => l.title === "Courier surcharge")!;
    await removeLineFromOrder(order.id, line.id, rootReach());

    const removed = await lastOrderChange(order.id);
    expect(Number(removed.totalCents!.from)).toBe(before + 5_000);
    expect(Number(removed.totalCents!.to)).toBe(before);
  });

  it("🔒 an address correction records that it moved, never where to", async () => {
    // `shipTo` is tracked as `changed` and not `values`, and the registry says
    // why: it is a person's address, and an `Order` survives an erasure as a
    // fiscal record — so keeping the old value here would be the copy the
    // erasure missed.
    const order = await makeOrder();

    await setOrderAddress(
      order.id,
      {
        line1: "12 Sentinel Street",
        city: "Sentinelville",
        country: "IT",
      } as never,
      rootReach(),
    );

    const change = await lastOrderChange(order.id);
    expect(change.shipTo, "an address correction recorded nothing").toBeDefined();
    expect(change.shipTo!.from, "shipTo is `changed`, never a value").toBeNull();
    expect(change.shipTo!.to).toBeNull();

    const recorded = JSON.stringify(
      await prisma.changeRecord.findMany({
        where: { targetType: "order", targetId: order.id },
        include: { fields: true },
      }),
    );
    expect(recorded).not.toContain("Sentinel Street");
    expect(recorded).not.toContain("Sentinelville");
  });
});
