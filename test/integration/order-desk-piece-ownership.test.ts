import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustWorkflowCache } = await import("../../src/services/order/workflow/workflow.service.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { reserveProduct, releaseHoldById } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");

/**
 * The desk never takes, or sells, a piece another order holds (#337): by
 * converting a hold, by finalising a draft that lost its own, or by adding a
 * line to a placed order. Each refusal names the piece, and a race has one
 * winner.
 */
describe("a piece another order holds (#337)", () => {
  let app: FastifyInstance;
  let cookie: string;
  let customerId: string;
  let seq = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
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
    await prisma.country.create({ data: { code: "IT", name: "Italy" } });
    const zone = await prisma.shippingZone.create({ data: { name: "IT", countryCodes: ["IT"] } });
    const method = await prisma.shippingMethod.create({
      data: {
        key: "courier",
        title: "Courier",
        deliveryType: "HOME_DELIVERY",
        enabled: true,
        requiresAddress: true,
      },
    });
    await prisma.shippingRate.create({
      data: { zoneId: zone.id, methodId: method.id, amountMinor: 0, currencyCode: "EUR" },
    });
    await bustCurrencyCache();
    await bustSaleRules();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    customerId = (await prisma.user.create({ data: { email: "buyer@x.com" } })).id;
  });

  const later = () => new Date(Date.now() + 7_200_000);
  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const refusal = (res: { statusCode: number; json: () => unknown }) => {
    const body = res.json() as { error?: { key?: string; message?: string } };
    return [res.statusCode, body.error?.key, body.error?.message];
  };

  async function piece(over: { kind?: string; quantity?: number } = {}) {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(seq += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Bag ${slug}`,
        slug,
        status: "PUBLISHED",
        data: {
          price_cents: 10000,
          availability: "in_stock",
          product_kind: over.kind ?? "PHYSICAL",
          reference: `REF-${slug}`,
        },
      },
    });
    const unit = await ensureImplicitUnit(entry.id);
    if (over.quantity !== undefined) {
      await prisma.productUnit.update({
        where: { id: unit.id },
        data: { tracksQuantity: true, quantity: over.quantity },
      });
    }
    return { id: entry.id, unitId: unit.id, reference: `REF-${slug}` };
  }

  async function open(lines: { productEntryId: string; quantity?: number }[]): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: { cookie },
      payload: { userId: customerId, lines },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return (res.json() as { order: { id: string } }).order.id;
  }
  const openEmpty = async () => open([{ productEntryId: (await piece({ kind: "SERVICE" })).id }]);

  const convert = async (holdId: string, orderId: string) =>
    app.inject({
      method: "POST",
      url: `/admin/reservations/${holdId}/convert`,
      headers: { cookie, "if-match": String((await orderRow(orderId)).version) },
      payload: { orderId },
    });

  const onDraft = async (method: "PUT" | "POST", id: string, path: string, payload: object) =>
    app.inject({
      method,
      url: `/admin/orders/drafts/${id}${path}`,
      headers: { cookie, "if-match": String((await orderRow(id)).version) },
      payload,
    });

  async function readyToFinalise(id: string) {
    const address = { address1: "Via 1", city: "Rome", zip: "00100", countryCode: "IT" };
    const at = await onDraft("PUT", id, "/address", { address });
    expect([at.statusCode, at.body]).toEqual([200, at.body]);
    const by = await onDraft("PUT", id, "/shipping", {
      shippingMethodId: (await prisma.shippingMethod.findFirstOrThrow()).id,
    });
    expect([by.statusCode, by.body]).toEqual([200, by.body]);
  }
  const finalise = (id: string) =>
    onDraft("POST", id, "/finalise", { consent: { channel: "phone", docVersion: "t-1" } });

  const holdOn = (orderId: string) =>
    prisma.reservation.findFirstOrThrow({ where: { orderId, status: "ACTIVE" } });

  /** Runs `work` while this connection keeps the rows of `sql`, until `waiting` sessions queue. */
  async function rendezvous<T>(unitId: string, waiting: number, work: () => Promise<T>) {
    let running!: Promise<T>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "reservations" WHERE "product_unit_id" = ${unitId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "id" FROM "product_units" WHERE "id" = ${unitId} FOR UPDATE`;
        running = work();
        const until = Date.now() + 6_000;
        for (;;) {
          // Outside the transaction: inside one, the view is read once and kept.
          const [row] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (row!.n >= waiting) return;
          if (Date.now() > until) {
            const early = await Promise.race([running, Promise.resolve("still running")]);
            throw new Error(
              `only ${row!.n} of ${waiting} sessions queued: ${JSON.stringify(early)}`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      { timeout: 20_000 },
    );
    return running;
  }

  describe("converting a hold", () => {
    it("refuses another draft's hold, naming the piece and who has it", async () => {
      const bag = await piece();
      const theirs = await open([{ productEntryId: bag.id }]);
      const mine = await openEmpty();
      const hold = await holdOn(theirs);

      const res = await convert(hold.id, mine);
      const [status, key, message] = refusal(res);
      expect([status, key]).toEqual([409, "order_desk.hold_belongs_to_order"]);
      expect(message).toContain(bag.reference);
      expect(message).toContain((await orderRow(theirs)).orderNumber);

      expect((await holdOn(theirs)).id).toBe(hold.id);
      expect(await prisma.orderLine.count({ where: { orderId: mine } })).toBe(1);
    });

    it("refuses an unpaid order's hold", async () => {
      const bag = await piece();
      const placed = await open([{ productEntryId: bag.id }]);
      await readyToFinalise(placed);
      expect((await finalise(placed)).statusCode).toBe(200);
      const hold = await holdOn(placed);

      const res = await convert(hold.id, await openEmpty());
      expect(refusal(res).slice(0, 2)).toEqual([409, "order_desk.hold_belongs_to_order"]);
      expect((await holdOn(placed)).id).toBe(hold.id);
    });

    it("🔴 two drafts converting one basket's hold at once: one has it", async () => {
      const bag = await piece();
      const cart = await prisma.cart.create({ data: { token: "guest" } });
      const hold = await reserveProduct(bag.id, cart.id, later());
      const drafts = [await openEmpty(), await openEmpty()];

      const results = await rendezvous(bag.unitId, 2, () =>
        Promise.all(drafts.map((id) => convert(hold!.id, id))),
      );
      expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
      const lost = results.find((res) => res.statusCode === 409)!;
      expect(refusal(lost)[1]).toBe("order_desk.hold_belongs_to_order");
      expect(refusal(lost)[2]).toContain(bag.reference);
      const lines = await prisma.orderLine.findMany({ where: { productEntryId: bag.id } });
      const kept = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
      expect(lines.map((line) => line.orderId)).toEqual([kept.orderId]);
    });
  });

  describe("finalising a draft", () => {
    it("🔴 refuses when somebody else has the piece, and writes nothing", async () => {
      const bag = await piece();
      const id = await open([{ productEntryId: bag.id }]);
      await readyToFinalise(id);
      await releaseHoldById((await holdOn(id)).id);
      const cart = await prisma.cart.create({ data: { token: "rival" } });
      const rival = await reserveProduct(bag.id, cart.id, later());
      const before = await orderRow(id);

      const res = await finalise(id);
      expect(refusal(res).slice(0, 2)).toEqual([409, "order_desk.piece_taken"]);
      expect(refusal(res)[2]).toContain(bag.reference);
      expect(await orderRow(id)).toEqual(before);
      const kept = await prisma.reservation.findUniqueOrThrow({ where: { id: rival!.id } });
      expect([kept.status, kept.cartId]).toEqual(["ACTIVE", cart.id]);
    });

    it("takes a piece it lost again where it is free", async () => {
      const bag = await piece();
      const id = await open([{ productEntryId: bag.id }]);
      await readyToFinalise(id);
      await releaseHoldById((await holdOn(id)).id);

      expect((await finalise(id)).statusCode).toBe(200);
      expect((await holdOn(id)).productEntryId).toBe(bag.id);
      const unit = await prisma.productUnit.findUniqueOrThrow({ where: { id: bag.unitId } });
      expect(unit.availability).toBe("reserved");
    });

    it("holds the line's whole quantity of a counted unit, or refuses", async () => {
      const box = await piece({ quantity: 5 });
      const id = await open([{ productEntryId: box.id, quantity: 3 }]);
      await readyToFinalise(id);
      // Part of the hold went, and only one is free: two are missing.
      await prisma.reservation.update({
        where: { id: (await holdOn(id)).id },
        data: { quantity: 1 },
      });
      const cart = await prisma.cart.create({ data: { token: "rival" } });
      const rival = await reserveProduct(
        { productEntryId: box.id, productUnitId: box.unitId, quantity: 3 },
        cart.id,
        later(),
      );
      expect(refusal(await finalise(id)).slice(0, 2)).toEqual([409, "order_desk.piece_taken"]);

      await releaseHoldById(rival!.id);
      expect((await finalise(id)).statusCode).toBe(200);
      const held = await prisma.reservation.aggregate({
        where: { orderId: id, status: "ACTIVE" },
        _sum: { quantity: true },
      });
      expect(held._sum.quantity).toBe(3);
    });

    it("🔴 a rival's reservation and the finalising at once: the piece has one owner", async () => {
      const bag = await piece();
      const id = await open([{ productEntryId: bag.id }]);
      await readyToFinalise(id);
      await releaseHoldById((await holdOn(id)).id);
      const cart = await prisma.cart.create({ data: { token: "rival" } });

      const [res, rival] = await rendezvous(bag.unitId, 2, () =>
        Promise.all([finalise(id), reserveProduct(bag.id, cart.id, later())]),
      );
      expect([res.statusCode, rival === null]).toEqual(rival ? [409, false] : [200, true]);
      const active = await prisma.reservation.findMany({
        where: { productUnitId: bag.unitId, status: "ACTIVE" },
      });
      expect(active.map((hold) => hold.orderId ?? hold.cartId)).toEqual([rival ? cart.id : id]);
    });

    it("refuses a draft whose time is over, before the sweep has come", async () => {
      const id = await open([{ productEntryId: (await piece()).id }]);
      await readyToFinalise(id);
      await prisma.order.update({
        where: { id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(refusal(await finalise(id)).slice(0, 2)).toEqual([409, "order_desk.draft_expired"]);
      expect((await orderRow(id)).stateKey).toBe("draft");
    });
  });

  describe("adding a line to a placed order", () => {
    // Without its invoice: an invoiced order refuses a line before its piece is asked for.
    beforeEach(async () => {
      const { effectKeys } = await prisma.orderTransition.findFirstOrThrow({
        where: { key: "settle_payment" },
      });
      await prisma.orderTransition.update({
        where: { key: "settle_payment" },
        data: { effectKeys: effectKeys.filter((key) => key !== "effect.issue_invoice") },
      });
      bustWorkflowCache();
    });

    async function placed(stateKey: "paid" | "pending_payment") {
      const id = await open([{ productEntryId: (await piece()).id }]);
      await readyToFinalise(id);
      expect((await finalise(id)).statusCode).toBe(200);
      if (stateKey === "paid") {
        await transitionOrder(id, "paid", { kind: "system", reason: "test" });
        // An invoice would refuse the edit for a reason of its own.
        await prisma.order.update({ where: { id }, data: { invoiceNumber: null } });
      }
      return id;
    }
    const add = (id: string, productEntryId: string, quantity = 1) =>
      app.inject({
        method: "POST",
        url: `/admin/orders/${id}/lines`,
        headers: { cookie },
        payload: {
          productEntryId,
          title: "Extra",
          unitPriceCents: 5000,
          kind: "PHYSICAL",
          quantity,
        },
      });

    it.each(["paid", "pending_payment"] as const)(
      "🔴 %s: a piece a basket holds is refused by name, and no line or money is written",
      async (stateKey) => {
        const id = await placed(stateKey);
        const bag = await piece();
        const cart = await prisma.cart.create({ data: { token: "rival" } });
        await reserveProduct(bag.id, cart.id, later());
        const before = await orderRow(id);

        const res = await add(id, bag.id);
        expect(refusal(res).slice(0, 2)).toEqual([409, "order_desk.piece_taken"]);
        expect(refusal(res)[2]).toContain("Bag");
        expect(await prisma.orderLine.count({ where: { orderId: id } })).toBe(1);
        expect(await orderRow(id)).toEqual(before);
      },
    );

    it("🔴 two orders adding one piece at once: one has it", async () => {
      const orders = [await placed("paid"), await placed("paid")];
      const bag = await piece();
      const results = await rendezvous(bag.unitId, 2, () =>
        Promise.all(orders.map((id) => add(id, bag.id))),
      );
      expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409]);
      expect(await prisma.orderLine.count({ where: { productEntryId: bag.id } })).toBe(1);
    });

    it("🔴 an unpaid order HOLDS the piece: the payment sells it once, a cancellation frees it", async () => {
      const box = await piece({ quantity: 5 });
      const bag = await piece();
      const id = await placed("pending_payment");
      expect((await add(id, box.id, 2)).statusCode).toBe(201);
      expect((await add(id, bag.id)).statusCode).toBe(201);
      const unit = (unitId: string) =>
        prisma.productUnit.findUniqueOrThrow({ where: { id: unitId } });
      expect([(await unit(box.unitId)).quantity, (await unit(bag.unitId)).availability]).toEqual([
        5,
        "reserved",
      ]);

      await transitionOrder(id, "paid", { kind: "system", reason: "test" });
      expect([(await unit(box.unitId)).quantity, (await unit(bag.unitId)).availability]).toEqual([
        3,
        "sold",
      ]);
      expect(
        await prisma.orderEvent.count({
          where: { orderId: id, type: "stock_unavailable_at_sale" },
        }),
      ).toBe(0);

      const other = await placed("pending_payment");
      const scarf = await piece();
      expect((await add(other, scarf.id)).statusCode).toBe(201);
      await transitionOrder(
        other,
        "cancelled",
        { kind: "system", reason: "test" },
        { confirm: true },
      );
      expect((await unit(scarf.unitId)).availability).toBe("in_stock");
    });
  });
});
