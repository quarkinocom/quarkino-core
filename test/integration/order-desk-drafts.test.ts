import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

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
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { expireStaleDrafts, DRAFT_STATE_KEY } =
  await import("../../src/services/order/order-desk.service.js");
const { validateWorkflowGraph, loadOrderWorkflow } =
  await import("../../src/services/order/workflow/workflow.service.js");
const { processReservationRelease } =
  await import("../../src/lib/queue/workers/reservation-release.worker.js");
const { reserveProduct } = await import("../../src/repositories/cart/reservation.repository.js");
const { ordersByStatus, recentOrders, revenueByCurrency } =
  await import("../../src/repositories/dashboard/dashboard-commerce.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

/**
 * M39 T39.1b — the draft order.
 *
 * The two properties everything else rests on: a draft is INVISIBLE to the
 * customer, and it HOLDS what it is composed of. Both are asserted here by
 * sweeping the surfaces rather than by spot-checking one of them, because
 * exclusion by enumeration is exactly the thing that rots.
 */
describe("draft orders (M39 T39.1b)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let customerId: string;
  let customerCookie: string;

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
    await bustCurrencyCache();
    await bustSaleRules();

    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const zone = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: zone.id,
        name: "VAT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();

    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const customer = await prisma.user.create({ data: { email: "buyer@x.com" } });
    customerId = customer.id;
    customerCookie = `access_token=${app.jwt.sign({ userId: customer.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  /**
   * The headers a MUTATING desk call needs (M39 T39.1i): the admin cookie plus
   * the version the caller has read, as `If-Match`. Read from the row rather
   * than threaded through the test, so a test never accidentally asserts on a
   * version it invented.
   */
  const M = async (orderId: string) => ({
    ...H(),
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });
  let nextSlug = 0;

  async function makePiece(priceCents = 120000): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
      },
    });
    return entry.id;
  }

  async function openDraft(entryIds: string[], userId: string | null = customerId) {
    return app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: {
        ...(userId ? { userId } : { email: "guest@x.com" }),
        lines: entryIds.map((productEntryId) => ({ productEntryId })),
      },
    });
  }

  const availabilityOf = async (entryId: string): Promise<string> => {
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: entryId } });
    return String((entry.data as { availability?: unknown }).availability);
  };

  it("AC8 — the draft state is seeded as data, and the graph stays coherent", async () => {
    const workflow = await loadOrderWorkflow();
    const draft = workflow.stateByKey.get(DRAFT_STATE_KEY);
    expect(draft).toMatchObject({
      customerVisible: false,
      stockCommitted: false,
      isInitial: false,
      // Nothing transitions INTO a draft — an operator makes one — so it is a
      // second way in rather than an orphan.
      isEntry: true,
    });
    expect(validateWorkflowGraph(workflow.states, workflow.transitions)).toEqual([]);
  });

  it("AC2 — a draft holds each stock-bearing piece, attributably", async () => {
    const entryId = await makePiece();
    const res = await openDraft([entryId]);
    expect([res.statusCode, res.body]).toEqual([201, res.body]);

    const order = res.json().order;
    expect(order.status).toBe(DRAFT_STATE_KEY);
    expect(order.orderNumber.startsWith("DRAFT-")).toBe(true);
    expect(order.expiresAt).not.toBeNull();
    // Money still came from the shared pipeline: €1200 inclusive of 22%.
    expect(order.totalCents).toBe(120000);
    expect(order.netCents).toBe(98361);

    const holds = await prisma.reservation.findMany({ where: { orderId: order.id } });
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ status: "ACTIVE", cartId: null });
    expect(await availabilityOf(entryId)).toBe("reserved");
  });

  it("AC7 — a draft has no invoice number and no recorded consent", async () => {
    const entryId = await makePiece();
    const order = (await openDraft([entryId])).json().order;
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.invoiceNumber).toBeNull();
    expect(row.consentAcceptedAt).toBeNull();
    expect(row.consentDocVersion).toBeNull();
    expect(row.paymentIntentId).toBeNull();
    // The rules are frozen at FINALISATION, from the values in force then.
    expect(row.rulesSnapshot).toBeNull();
  });

  it("AC6 — a draft whose second piece is gone leaves no order and no holds", async () => {
    const good = await makePiece();
    const taken = await makePiece();
    // Somebody else already has the second piece.
    expect(await reserveProduct(taken, null, new Date(Date.now() + 3_600_000))).not.toBeNull();

    const before = await prisma.order.count();
    const res = await openDraft([good, taken]);
    expect(res.statusCode).toBe(409);
    expect(await prisma.order.count()).toBe(before);
    // The FIRST piece is untouched — the whole transaction rolled back.
    expect(await availabilityOf(good)).toBe("in_stock");
    expect(await prisma.reservation.count({ where: { productEntryId: good } })).toBe(0);
  });

  it("AC1 — a draft is invisible on every customer-facing order surface", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;

    // The sweep is over the customer order ROUTES, so a new one cannot quietly
    // forget: each is asked for the draft and must not have it.
    const cookie = { cookie: customerCookie };
    const list = await app.inject({ method: "GET", url: "/me/orders", headers: cookie });
    expect(list.statusCode).toBe(200);
    expect(list.json().orders).toHaveLength(0);

    const reads = [
      { method: "GET" as const, url: `/me/orders/${draft.id}`, payload: undefined },
      { method: "GET" as const, url: `/me/orders/${draft.id}/invoice`, payload: undefined },
      { method: "POST" as const, url: `/me/orders/${draft.id}/cancel`, payload: { confirm: true } },
      { method: "POST" as const, url: `/me/orders/${draft.id}/withdraw`, payload: {} },
    ];
    for (const read of reads) {
      const res = await app.inject({
        method: read.method,
        url: read.url,
        headers: cookie,
        ...(read.payload === undefined ? {} : { payload: read.payload }),
      });
      expect([read.url, res.statusCode, res.body]).toEqual([read.url, 404, res.body]);
    }

    // …and the guest lookup, which knows nothing about accounts.
    // A draft's provisional number is not even a well-formed order number, so
    // the guest lookup refuses it before the visibility rule is reached. Both
    // answers are a refusal; what must never happen is the order coming back.
    const lookup = await app.inject({
      method: "POST",
      url: "/orders/lookup",
      payload: { orderNumber: draft.orderNumber, email: "buyer@x.com" },
    });
    expect([400, 404]).toContain(lookup.statusCode);
    expect(lookup.body).not.toContain(draft.id);
  });

  it("AC5 — a draft appears in no dashboard total and no revenue figure", async () => {
    const entryId = await makePiece();
    await openDraft([entryId]);

    // The dashboard's own sources, asked directly: the widgets are thin wrappers
    // and it is these three that decide what a tile shows.
    const statuses = await ordersByStatus(ROOT_ORGANIZATION_ID);
    expect(statuses.find((row) => row.status === DRAFT_STATE_KEY)).toBeUndefined();
    expect(statuses.reduce((sum, row) => sum + row.count, 0)).toBe(0);
    expect(await recentOrders(10, ROOT_ORGANIZATION_ID)).toHaveLength(0);
    expect(
      await revenueByCurrency(new Date(0), new Date(Date.now() + 60_000), ROOT_ORGANIZATION_ID),
    ).toEqual(new Map());
  });

  it("AC3 — abandoning releases every hold and lands in a terminal state", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;

    const res = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/abandon`,
      headers: await M(draft.id),
      payload: { reason: "Client changed their mind." },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().order.status).toBe("cancelled");

    expect(await availabilityOf(entryId)).toBe("in_stock");
    const holds = await prisma.reservation.findMany({ where: { orderId: draft.id } });
    expect(holds.every((hold) => hold.status !== "ACTIVE")).toBe(true);
  });

  it("refuses to build on an order that is not a draft", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;
    await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/abandon`,
      headers: await M(draft.id),
      payload: {},
    });
    const second = await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${draft.id}/abandon`,
      headers: await M(draft.id),
      payload: {},
    });
    expect(second.statusCode).toBe(409);
  });

  it("🔴 F-202: one draft that cannot be abandoned does not stop the release of the others", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;
    await prisma.order.update({
      where: { id: draft.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    // A second "stale draft" that vanishes before the sweep reaches it: the
    // sweep selected its id, and abandoning it throws. It comes first.
    const realFindMany = prisma.order.findMany.bind(prisma.order);
    const spy = vi.spyOn(prisma.order, "findMany").mockImplementationOnce((async (
      args: unknown,
    ) => {
      const rows = (await realFindMany(args as never)) as { id: string }[];
      return [{ id: "00000000-0000-4000-8000-00000000dead" }, ...rows];
    }) as never);
    try {
      expect(await expireStaleDrafts()).toBe(1);
    } finally {
      spy.mockRestore();
    }
    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.stateKey).toBe("cancelled");
    expect(await availabilityOf(entryId)).toBe("in_stock");
  });

  it("AC4 — the expiry sweep kills a stale draft once, and twice changes nothing", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;
    await prisma.order.update({
      where: { id: draft.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    expect(await expireStaleDrafts()).toBe(1);
    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.stateKey).toBe("cancelled");
    expect(await availabilityOf(entryId)).toBe("in_stock");

    // Idempotent: a second run finds nothing left in the draft state.
    expect(await expireStaleDrafts()).toBe(0);
    const events = await prisma.orderEvent.count({
      where: { orderId: draft.id, type: "cancelled" },
    });
    expect(events).toBeLessThanOrEqual(1);
  });

  it("the scheduled sweep is what actually runs the draft expiry", async () => {
    const entryId = await makePiece();
    const draft = (await openDraft([entryId])).json().order;
    // Both the draft and the hold it took are past their time — which is what
    // the worker meets in production, since they share one TTL.
    const past = new Date(Date.now() - 60_000);
    await prisma.order.update({ where: { id: draft.id }, data: { expiresAt: past } });
    await prisma.reservation.updateMany({
      where: { orderId: draft.id },
      data: { expiresAt: past },
    });

    await processReservationRelease({} as never);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.stateKey).toBe("cancelled");
    expect(await availabilityOf(entryId)).toBe("in_stock");
  });

  it("the desk is its own capability: orders:manage alone cannot open a draft", async () => {
    const entryId = await makePiece();
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "order_clerk", name: "Order clerk", isSystem: false, level: 40 },
    });
    // Everything a fulfilment operator needs to move an order through its
    // states — and nothing that lets them invent one.
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "orders:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    const clerkCookie = `access_token=${app.jwt.sign({ userId: clerk.id })}`;

    const denied = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: clerkCookie },
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    expect(denied.statusCode).toBe(403);

    // …and the same person, given the desk, may.
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await invalidateUser(clerk.id);
    const allowed = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie: clerkCookie },
      payload: { userId: customerId, lines: [{ productEntryId: entryId }] },
    });
    expect(allowed.statusCode).toBe(201);
  });
});
