import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { InjectBody } from "../helpers/http.js";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const mockStripe = vi.hoisted(() => ({
  refundPaymentIntent: vi.fn().mockResolvedValue({ id: "re_1" }),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => mockStripe);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { reserveManyForOrder } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { transitionOrder, availableTransitions } =
  await import("../../src/services/order/workflow/transition.service.js");
const { loadOrderWorkflow, bustWorkflowCache, validateWorkflowGraph } =
  await import("../../src/services/order/workflow/workflow.service.js");
const { runDueAutoTransitions } =
  await import("../../src/services/order/workflow/auto-transition.service.js");
const { defineOrderEffectForTest } =
  await import("../../src/services/order/workflow/effect-registry.js");

/**
 * The data-driven order workflow (M29 T29.13). The headline the whole task is
 * built for is at the bottom: an owner adds a state, a transition and its
 * notification through the API, and an order moves through it — with no deploy.
 */
describe("order workflow (T29.13)", () => {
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
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });

  let seq = 0;
  async function makeOrder(over: Record<string, unknown> = {}) {
    seq += 1;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const piece = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${seq}`,
        slug: `piece-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
    const order = await prisma.order.create({
      data: {
        orderNumber: `DEMO-T-${seq}`,
        email: "buyer@x.com",
        subtotalCents: 120000,
        totalCents: 120000,
        netCents: 98361,
        vatCents: 21639,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: { create: [{ productEntryId: piece.id, title: "Piece", unitPriceCents: 120000 }] },
        ...over,
      },
      include: { lines: true },
    });
    return { order, pieceId: piece.id };
  }

  const SYSTEM = { kind: "system", reason: "test" } as const;

  describe("AC1/AC2 — the seeded graph behaves like the enum it replaced", () => {
    it("carries the enum's eight states, plus the draft, and their edges", async () => {
      const workflow = await loadOrderWorkflow();
      // `draft` sorts first (M39 T39.1b): it is where an operator BUILDS an
      // order, so it sits before the state a placed one starts in. The eight
      // below it are still the eight enum values this graph replaced.
      expect(workflow.states.map((s) => s.key)).toEqual([
        "draft",
        "pending_payment",
        "paid",
        "handed_to_courier",
        "shipped",
        "out_for_delivery",
        "delivered",
        "cancelled",
        "refunded",
      ]);
      expect(validateWorkflowGraph(workflow.states, workflow.transitions)).toEqual([]);
    });

    it("walks the ladder one rung at a time", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      for (const next of ["handed_to_courier", "shipped", "out_for_delivery", "delivered"]) {
        const result = await transitionOrder(order.id, next, SYSTEM);
        expect(result.order.stateKey).toBe(next);
      }
    });

    it("AC2 — refuses a jump, naming where the order CAN go", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await expect(transitionOrder(order.id, "delivered", SYSTEM)).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "order.invalid_status_transition",
      });
      // The error carries the real alternatives, which is the point of it.
      await transitionOrder(order.id, "handed_to_courier", SYSTEM).catch(() => undefined);
      const options = await availableTransitions("paid", SYSTEM);
      expect(options.map((t) => t.toKey).sort()).toEqual([
        "cancelled",
        "handed_to_courier",
        "refunded",
      ]);
    });
  });

  describe("AC3/AC5 — a refusal or a failure leaves nothing behind", () => {
    it("AC3 — a failing guard is a 422 and no effect ran", async () => {
      // `cancel_paid` guards on explicit confirmation; without it, nothing moves.
      const { order, pieceId } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await prisma.entry.update({
        where: { id: pieceId },
        data: { data: { price_cents: 120000, availability: "sold" } },
      });

      await expect(
        transitionOrder(order.id, "cancelled", { kind: "customer", userId: "u" }),
      ).rejects.toMatchObject({ statusCode: 422, messageKey: "order.cancel_must_confirm" });

      const after = await prisma.order.findUnique({ where: { id: order.id } });
      expect(after?.stateKey).toBe("paid");
      expect(after?.cancelledAt).toBeNull();
      // The piece was never restocked, and Stripe was never called.
      const piece = await prisma.entry.findUnique({ where: { id: pieceId } });
      expect((piece?.data as { availability: string }).availability).toBe("sold");
      expect(mockStripe.refundPaymentIntent).not.toHaveBeenCalled();
    });

    it("AC5 — an in-transaction effect that throws rolls the whole move back", async () => {
      defineOrderEffectForTest({
        key: "effect.explode_for_test",
        kind: "effect",
        description: "Always throws — proves the transaction unwinds.",
        run: () => Promise.reject(new Error("boom")),
      });
      await prisma.orderTransition.update({
        where: { key: "hand_to_courier" },
        data: { effectKeys: ["effect.snapshot_tracking", "effect.explode_for_test"] },
      });
      bustWorkflowCache();

      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await expect(
        transitionOrder(order.id, "handed_to_courier", SYSTEM, { trackingCode: "T-1" }),
      ).rejects.toThrow("boom");

      const after = await prisma.order.findUnique({
        where: { id: order.id },
        include: { events: true },
      });
      expect(after?.stateKey).toBe("paid");
      expect(after?.trackingCode).toBeNull();
      expect(after?.events.map((e) => e.type)).not.toContain("handed_to_courier");
    });

    it("AC4 — a post-effect failure leaves the state change standing", async () => {
      mockNotify.notify.mockRejectedValueOnce(new Error("queue is down"));
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });

      const result = await transitionOrder(order.id, "handed_to_courier", SYSTEM);
      expect(result.order.stateKey).toBe("handed_to_courier");
      expect(result.postEffectFailures).toEqual(["post.notify:order.handed_to_courier"]);

      const after = await prisma.order.findUnique({ where: { id: order.id } });
      expect(after?.stateKey).toBe("handed_to_courier");
    });
  });

  describe("AC9 — who may invoke what", () => {
    it("a customer may only invoke a customer-invokable transition", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      // `refund` is admin-only.
      await expect(
        transitionOrder(order.id, "refunded", { kind: "customer", userId: "u" }),
      ).rejects.toMatchObject({ statusCode: 403 });
    });

    it("an admin without the transition's capability is refused", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await expect(
        transitionOrder(order.id, "handed_to_courier", {
          kind: "admin",
          adminUserId: "a",
          capabilities: new Set<string>(),
        }),
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe("AC11 — the trail", () => {
    it("writes exactly one event per transition, with the move recorded on it", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await transitionOrder(order.id, "handed_to_courier", SYSTEM, { note: "Left the atelier." });

      const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
      expect(events).toHaveLength(1);
      // The note is the operator's and kept apart; the text is the move's label,
      // snapshotted, and made when it is read (#312, F-065).
      expect(events[0]).toMatchObject({
        type: "handed_to_courier",
        message: null,
        note: "Left the atelier.",
        messageKey: "order.event.transition",
        params: { transition: "hand_to_courier", label: expect.any(String) },
      });
      expect(events[0]?.metadata).toMatchObject({
        transition: "hand_to_courier",
        from: "paid",
        to: "handed_to_courier",
      });
    });
  });

  describe("AC7 — an order in a retired state is not stranded", () => {
    it("still reads, has no moves left, and says so when pushed", async () => {
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      await prisma.orderTransition.deleteMany({ where: { fromKey: "paid" } });
      await prisma.orderState.delete({ where: { key: "paid" } });
      bustWorkflowCache();

      const read = await app.inject({
        method: "GET",
        url: `/admin/orders/${order.id}`,
        headers: H(),
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().order.status).toBe("paid"); // it kept its key
      expect(await availableTransitions("paid", SYSTEM)).toEqual([]);

      await expect(transitionOrder(order.id, "delivered", SYSTEM)).rejects.toMatchObject({
        statusCode: 409,
        messageKey: "order.state_retired",
      });
    });
  });

  describe("AC8/AC13 — the workflow API refuses an incoherent or unsafe edit", () => {
    const put = (path: string, payload: InjectBody) =>
      app.inject({ method: "PUT", url: `/admin/order-workflow/${path}`, headers: H(), payload });

    it("reports a state nothing leads to yet, rather than refusing to create it", async () => {
      // Reachability is a property of the EDGES, so a brand-new state has none
      // yet — refusing it would make a new state impossible to create at all.
      const res = await put("states", { key: "orphan", name: "Orphan", category: "PROCESSING" });
      expect(res.statusCode).toBe(200);
      expect(res.json().problems).toContainEqual({
        code: "unreachable_state",
        detail: "orphan",
        messageKey: "order_workflow.unreachable_state",
        message: expect.stringContaining("orphan"),
      });
      // …told in the reader's language, with `detail` kept as the data (#221).
      const fa = await app.inject({
        method: "GET",
        url: "/admin/order-workflow/",
        headers: { ...H(), "accept-language": "fa" },
      });
      expect(fa.json().problems).toContainEqual(
        expect.objectContaining({
          code: "unreachable_state",
          detail: "orphan",
          message: "هیچ مسیری به «orphan» نمی‌رسد — سفارش هرگز به آن نمی‌رسد.",
        }),
      );
    });

    it("AC8 — refuses an EDGE change that strands a state", async () => {
      // Removing the only route into `shipped` would orphan it.
      const res = await app.inject({
        method: "DELETE",
        url: "/admin/order-workflow/transitions/ship",
        headers: H(),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error?.message ?? res.json().message).toContain("shipped");
    });

    it("refuses a second rule for a move that already has one", async () => {
      const res = await put("transitions", {
        key: "hand_to_courier_again",
        label: "Again",
        fromKey: "paid",
        toKey: "handed_to_courier",
      });
      expect(res.statusCode).toBe(409);
    });

    it("🔒 AC13 — refuses an effect key the code registry does not know", async () => {
      const res = await put("transitions", {
        key: "hand_to_courier",
        label: "Handed to the courier",
        fromKey: "paid",
        toKey: "handed_to_courier",
        effectKeys: ["effect.drop_the_database"],
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error?.message ?? res.json().message).toContain("effect.drop_the_database");
    });

    it("🔴 F-201: refuses an event argument the boot check would refuse, naming the field", async () => {
      for (const reference of ["post.notify:nope", "post.notify_ops:nope"]) {
        const res = await put("transitions", {
          key: "hand_to_courier",
          label: "Handed to the courier",
          fromKey: "paid",
          toKey: "handed_to_courier",
          postEffectKeys: [reference],
        });
        expect(res.statusCode).toBe(422);
        const body = res.json();
        expect(JSON.stringify(body)).toContain("postEffectKeys");
        expect(JSON.stringify(body)).toContain("nope");
      }
      // Nothing was written: the stored move still has the seeded effects.
      const stored = await prisma.orderTransition.findUniqueOrThrow({
        where: { key: "hand_to_courier" },
      });
      expect(stored.postEffectKeys).not.toContain("post.notify:nope");
    });

    it("🔒 AC13 — refuses an effect used in the wrong phase", async () => {
      // `post.notify` is a post-effect; it cannot be smuggled into the transaction.
      const res = await put("transitions", {
        key: "hand_to_courier",
        label: "Handed to the courier",
        fromKey: "paid",
        toKey: "handed_to_courier",
        effectKeys: ["post.notify:order.shipped"],
      });
      expect(res.statusCode).toBe(422);
    });

    it("refuses to retire a state that orders are sitting in", async () => {
      await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      const res = await app.inject({
        method: "DELETE",
        url: "/admin/order-workflow/states/paid",
        headers: H(),
      });
      expect(res.statusCode).toBe(409);
    });

    it("🔒 editing needs settings:manage; reading needs only orders:manage", async () => {
      const fulfillment = await prisma.user.create({
        data: { email: "ops@x.com", role: "ADMIN" },
      });
      await giveSystemRole(fulfillment.id, "fulfillment");
      const cookie = `access_token=${app.jwt.sign({ userId: fulfillment.id })}`;

      const read = await app.inject({
        method: "GET",
        url: "/admin/order-workflow",
        headers: { cookie },
      });
      expect(read.statusCode).toBe(200);

      const write = await app.inject({
        method: "PUT",
        url: "/admin/order-workflow/states",
        headers: { cookie },
        payload: { key: "paid", name: "Paid", category: "PROCESSING" },
      });
      expect(write.statusCode).toBe(403);
    });
  });

  describe("AC10 — timed transitions", () => {
    it("fires once per order, and not before its time", async () => {
      await prisma.orderTransition.update({
        where: { key: "cancel_unpaid" },
        data: { autoAfterMinutes: 30 },
      });
      bustWorkflowCache();

      const { order: fresh } = await makeOrder();
      const { order: stale, pieceId } = await makeOrder();
      // Age the second one past the limit, and hold its piece.
      await prisma.order.update({
        where: { id: stale.id },
        data: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) },
      });
      // The order's own hold (#8: F-090), not a piece merely marked reserved.
      expect(
        await reserveManyForOrder([pieceId], stale.id, new Date(Date.now() + 3_600_000)),
      ).toBeNull();

      expect(await runDueAutoTransitions()).toMatchObject({ moved: 1 });
      expect((await prisma.order.findUnique({ where: { id: stale.id } }))?.stateKey).toBe(
        "cancelled",
      );
      expect((await prisma.order.findUnique({ where: { id: fresh.id } }))?.stateKey).toBe(
        "pending_payment",
      );
      // Its piece went back on sale.
      const piece = await prisma.entry.findUnique({ where: { id: pieceId } });
      expect((piece?.data as { availability: string }).availability).toBe("in_stock");

      // Idempotent: the order has left the `from` state, so a second sweep is a no-op.
      expect(await runDueAutoTransitions()).toMatchObject({ moved: 0 });
    });
  });

  describe("AC6 — a new state, a new move and its email, with no deploy", () => {
    it("is configured through the API and an order walks through it", async () => {
      // 1. A state between `paid` and `handed_to_courier`.
      const state = await app.inject({
        method: "PUT",
        url: "/admin/order-workflow/states",
        headers: H(),
        payload: {
          key: "in_atelier",
          name: "In the atelier",
          category: "PROCESSING",
          paid: true,
          stockCommitted: true,
          sortOrder: 25,
        },
      });
      expect(state.statusCode).toBe(200);
      // It has no route in yet, and the screen is told exactly that.
      expect(state.json().problems).toContainEqual(
        expect.objectContaining({ code: "unreachable_state", detail: "in_atelier" }),
      );

      // 2. The move into it — after which the graph is coherent again.
      const edgeIn = await app.inject({
        method: "PUT",
        url: "/admin/order-workflow/transitions",
        headers: H(),
        payload: {
          key: "begin_atelier",
          label: "Sent to the atelier",
          fromKey: "paid",
          toKey: "in_atelier",
          requiredCapability: "orders:manage",
          postEffectKeys: ["post.notify:order.shipped"],
        },
      });
      expect(edgeIn.statusCode).toBe(200);
      expect(edgeIn.json().problems).toEqual([]);

      const edgeOut = await app.inject({
        method: "PUT",
        url: "/admin/order-workflow/transitions",
        headers: H(),
        payload: {
          key: "leave_atelier",
          label: "Left the atelier",
          fromKey: "in_atelier",
          toKey: "handed_to_courier",
          requiredCapability: "orders:manage",
        },
      });
      expect(edgeOut.statusCode).toBe(200);

      // 3. An order walks the new route — through the ordinary admin endpoint.
      const { order } = await makeOrder({ stateKey: "paid", paymentStatus: "PAID" });
      const moved = await app.inject({
        method: "PATCH",
        url: `/admin/orders/${order.id}/status`,
        headers: H(),
        payload: { status: "in_atelier" },
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json().order.status).toBe("in_atelier");
      // And the notification the owner wired fired.
      expect(mockNotify.notify).toHaveBeenCalledWith(
        "order.shipped",
        expect.anything(),
        // A GUEST order (no `userId`) addresses an ANONYMOUS recipient since M41
        // T41.4a: an address with no account behind it, carrying a link back to
        // the record it was read from. The address still comes from the ORDER and
        // never from a request body — which is the whole point of the type.
        // The inbox and the push are an account's, so a guest is given nothing on
        // them. The text is not (#68): it goes to the order's own phone, and
        // stands aside on an order that has none, as this one.
        expect.objectContaining({
          anonymous: [expect.objectContaining({ address: "buyer@x.com", originType: "order" })],
          accountKinds: ["inbox", "push"],
        }),
      );

      const onward = await app.inject({
        method: "PATCH",
        url: `/admin/orders/${order.id}/status`,
        headers: H(),
        payload: { status: "handed_to_courier" },
      });
      expect(onward.statusCode).toBe(200);
    });
  });
});
