import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const { reserveManyForOrder, reserveProduct, releaseExpiredReservations } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { extendHold, notifyExpiringHolds } =
  await import("../../src/services/cart/reservation-admin.service.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");
const { registerWarranty } = await import("../../src/services/inventory/warranty.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

await composeFirstParty();

/**
 * An order acts on its OWN holds (#8: F-090, F-091, F-124).
 *
 * Every case puts two buyers on one one-of-one piece: order A, whose hold has
 * lapsed, and order B, who holds the piece now. What A does must never reach
 * B's hold, and what the sweep does must never end a hold an order still owns.
 */
describe("an order's own holds (#8)", () => {
  const SYSTEM = { kind: "system", reason: "test" } as const;
  const LATER = () => new Date(Date.now() + 24 * 3_600_000);
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  async function makePiece() {
    seq += 1;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Piece ${seq}`,
        slug: `own-holds-piece-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 120000, availability: "in_stock" },
      },
    });
  }

  async function makeOrder(pieceId: string, over: Record<string, unknown> = {}) {
    seq += 1;
    return prisma.order.create({
      data: {
        orderNumber: `DEMO-OH-${seq}`,
        email: `buyer${seq}@x.com`,
        subtotalCents: 120000,
        totalCents: 120000,
        netCents: 98361,
        vatCents: 21639,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: { create: [{ productEntryId: pieceId, title: "Piece", unitPriceCents: 120000 }] },
        ...over,
      },
    });
  }

  const unitOf = async (pieceId: string) =>
    prisma.productUnit.findFirstOrThrow({
      where: {
        translationGroupId: (await prisma.entry.findUniqueOrThrow({ where: { id: pieceId } }))
          .translationGroupId,
      },
    });
  const holdsOf = (orderId: string) =>
    prisma.reservation.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });

  it("🔴 F-090 — cancelling an order whose hold lapsed leaves another buyer's hold alone", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id);
    const b = await makeOrder(piece.id);
    expect(await reserveManyForOrder([piece.id], b.id, LATER())).toBeNull();

    await transitionOrder(a.id, "cancelled", SYSTEM, { confirm: true });

    const [bHold] = await holdsOf(b.id);
    expect(bHold!.status).toBe("ACTIVE");
    expect((await unitOf(piece.id)).availability).toBe("reserved");
  });

  it("🔴 F-090 — a late payment does not buy a piece another buyer holds; the order says so", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id);
    const b = await makeOrder(piece.id);
    expect(await reserveManyForOrder([piece.id], b.id, LATER())).toBeNull();

    await transitionOrder(a.id, "paid", SYSTEM);

    // The money is real, so A is paid…
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).stateKey).toBe("paid");
    // …and B still holds the piece, which is not sold.
    const [bHold] = await holdsOf(b.id);
    expect(bHold!.status).toBe("ACTIVE");
    expect((await unitOf(piece.id)).availability).toBe("reserved");
    expect(await holdsOf(a.id)).toEqual([]);
    expect(await prisma.stockMovement.count({ where: { kind: "sold_out" } })).toBe(0);
    // What A could not have is on A, for an operator to settle.
    const events = await prisma.orderEvent.findMany({
      where: { orderId: a.id, type: "stock_unavailable_at_sale" },
    });
    expect(events).toHaveLength(1);
  });

  it("F-090 — an order sells what it holds, and a cancellation gives back what IT sold", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id, { paymentIntentId: "pi_own_holds" });
    expect(await reserveManyForOrder([piece.id], a.id, LATER())).toBeNull();

    await transitionOrder(a.id, "paid", SYSTEM);
    expect((await unitOf(piece.id)).availability).toBe("sold");
    expect((await holdsOf(a.id)).map((h) => h.status)).toEqual(["CONSUMED"]);

    await transitionOrder(a.id, "cancelled", SYSTEM, {
      confirm: true,
      skipEffectKeys: ["pre.refund_payment"],
    });
    expect((await unitOf(piece.id)).availability).toBe("in_stock");
    expect((await holdsOf(a.id)).map((h) => h.status)).toEqual(["RELEASED"]);
    expect(await prisma.stockMovement.count({ where: { kind: "returned_in" } })).toBe(1);
  });

  it("F-090 — a sale with no hold is recorded against the order it went to", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id);

    await transitionOrder(a.id, "paid", SYSTEM);

    expect((await unitOf(piece.id)).availability).toBe("sold");
    expect((await holdsOf(a.id)).map((h) => h.status)).toEqual(["CONSUMED"]);
  });

  it("🔴 F-091 — the sweep does not end a hold an order still owns; a cart's lapsed hold still goes", async () => {
    const orderPiece = await makePiece();
    const cartPiece = await makePiece();
    const a = await makeOrder(orderPiece.id);
    const past = new Date(Date.now() - 3_600_000);
    expect(await reserveManyForOrder([orderPiece.id], a.id, past)).toBeNull();
    const cart = await prisma.cart.create({ data: {} });
    expect(await reserveProduct(cartPiece.id, cart.id, past)).not.toBeNull();

    expect(await releaseExpiredReservations()).toBe(1);

    const [aHold] = await holdsOf(a.id);
    expect(aHold!.status).toBe("ACTIVE");
    expect((await unitOf(orderPiece.id)).availability).toBe("reserved");
    const cartHold = await prisma.reservation.findFirstOrThrow({ where: { cartId: cart.id } });
    expect(cartHold.status).toBe("RELEASED");
    expect((await unitOf(cartPiece.id)).availability).toBe("in_stock");

    // The order's own end releases it.
    await transitionOrder(a.id, "cancelled", SYSTEM, { confirm: true });
    expect((await holdsOf(a.id)).map((h) => h.status)).toEqual(["RELEASED"]);
    expect((await unitOf(orderPiece.id)).availability).toBe("in_stock");
  });

  it("🔴 F-214 — a sold serial is named on its line, so its warranty can be registered", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id, { email: "owner@x.com" });
    expect(await reserveManyForOrder([piece.id], a.id, LATER())).toBeNull();
    const unit = await unitOf(piece.id);
    const item = await prisma.inventoryItem.create({
      data: {
        productUnitId: unit.id,
        organizationId: unit.organizationId,
        serial: `SN-F214-${seq}`,
        state: "AVAILABLE",
      },
    });

    await transitionOrder(a.id, "paid", SYSTEM);

    const [line] = await prisma.orderLine.findMany({ where: { orderId: a.id } });
    expect(line!.inventoryItemId).toBe(item.id);
    const paid = await prisma.order.findUniqueOrThrow({ where: { id: a.id } });
    await expect(
      registerWarranty({
        organizationId: paid.organizationId,
        serial: item.serial,
        orderReference: paid.orderNumber!,
        email: "owner@x.com",
      }),
    ).resolves.toMatchObject({ serial: item.serial });
    expect(await prisma.warrantyRegistration.count({ where: { inventoryItemId: item.id } })).toBe(
      1,
    );
  });

  it("🔴 F-093 — cancelling the first of two sales returns the first piece, not the last one sold", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id, { paymentIntentId: "pi_f093_a" });
    const b = await makeOrder(piece.id, { paymentIntentId: "pi_f093_b" });
    await ensureImplicitUnit(piece.id);
    const unit = await unitOf(piece.id);
    const [first, second] = await Promise.all(
      [1, 2].map((n) =>
        prisma.inventoryItem.create({
          data: {
            productUnitId: unit.id,
            organizationId: unit.organizationId,
            serial: `SN-F093-${seq}-${n}`,
            state: "AVAILABLE",
            acquiredAt: new Date(Date.UTC(2026, 0, n)),
          },
        }),
      ),
    );

    await transitionOrder(a.id, "paid", SYSTEM);
    // A second piece is on the shelf: what a receipt or an adjustment would
    // say of a unit with stock left (F-092 makes that the sale's own answer).
    await prisma.productUnit.update({ where: { id: unit.id }, data: { availability: "in_stock" } });
    await transitionOrder(b.id, "paid", SYSTEM);
    expect(
      (await prisma.inventoryItem.findMany({ where: { productUnitId: unit.id } })).map(
        (i) => i.state,
      ),
    ).toEqual(["SOLD", "SOLD"]);

    await transitionOrder(a.id, "cancelled", SYSTEM, {
      confirm: true,
      skipEffectKeys: ["pre.refund_payment"],
    });

    expect((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: first!.id } })).state).toBe(
      "AVAILABLE",
    );
    expect(
      (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: second!.id } })).state,
    ).toBe("SOLD");
  });

  const OPERATOR = {
    adminUserId: "admin-1",
    capabilities: new Set<never>(),
    organizationId: ROOT_ORGANIZATION_ID,
    orgScope: "all_orgs" as const,
  };

  it("🔴 F-091 — a finalised order's hold ends with the order: it is not extended on a date", async () => {
    const piece = await makePiece();
    const a = await makeOrder(piece.id); // finalised: no expiry of its own
    expect(await reserveManyForOrder([piece.id], a.id, LATER())).toBeNull();
    const [hold] = await holdsOf(a.id);

    await expect(
      extendHold(hold!.id, { hours: 1, reason: "customer asked" }, OPERATOR),
    ).rejects.toMatchObject({ statusCode: 409, messageKey: "order_desk.hold_ends_with_order" });
    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(after.expiresAt.getTime()).toBe(hold!.expiresAt.getTime());
  });

  it("🔴 F-091 — extending a draft's hold moves the draft's end with it", async () => {
    const piece = await makePiece();
    const end = LATER();
    const draft = await makeOrder(piece.id, { stateKey: "draft", expiresAt: end });
    expect(await reserveManyForOrder([piece.id], draft.id, end)).toBeNull();
    const [hold] = await holdsOf(draft.id);

    const { expiresAt } = await extendHold(
      hold!.id,
      { hours: 2, reason: "customer asked" },
      OPERATOR,
    );
    expect(expiresAt.getTime()).toBe(end.getTime() + 2 * 3_600_000);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: draft.id } });
    expect(order.expiresAt!.getTime()).toBe(expiresAt.getTime());
  });

  it("🔴 F-091 — a finalised order's hold is not announced as about to expire; a cart's is", async () => {
    const orderPiece = await makePiece();
    const cartPiece = await makePiece();
    const soon = new Date(Date.now() + 30 * 60_000);
    const a = await makeOrder(orderPiece.id);
    expect(await reserveManyForOrder([orderPiece.id], a.id, soon)).toBeNull();
    const holder = await prisma.user.create({ data: { email: `holder-${seq}@x.com` } });
    const cart = await prisma.cart.create({ data: { userId: holder.id } });
    expect(await reserveProduct(cartPiece.id, cart.id, soon)).not.toBeNull();

    await notifyExpiringHolds();

    const announced = mockNotify.notify.mock.calls.map(
      (call) => JSON.stringify(call[1] ?? {}) + JSON.stringify(call[2] ?? {}),
    );
    const [orderHold] = await holdsOf(a.id);
    const cartHold = await prisma.reservation.findFirstOrThrow({ where: { cartId: cart.id } });
    expect(announced.some((text) => text.includes(cartHold.id))).toBe(true);
    expect(announced.some((text) => text.includes(orderHold!.id))).toBe(false);
  });

  it("🔴 F-124 — a hold released between the read and the write is not extended", async () => {
    const piece = await makePiece();
    const cart = await prisma.cart.create({ data: {} });
    const hold = (await reserveProduct(piece.id, cart.id, LATER()))!;
    const before = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });

    // The stagger: the hold is read ACTIVE, then let go before the write.
    const read = prisma.reservation.findFirst.bind(prisma.reservation);
    const spy = vi.spyOn(prisma.reservation, "findFirst").mockImplementationOnce((async (
      args: Parameters<typeof read>[0],
    ) => {
      const row = await read(args);
      await prisma.reservation.update({
        where: { id: hold.id },
        data: { status: "RELEASED", releasedAt: new Date() },
      });
      return row;
    }) as never);

    try {
      await expect(
        extendHold(
          hold.id,
          { hours: 1, reason: "customer asked" },
          {
            adminUserId: "admin-1",
            capabilities: new Set(),
            organizationId: ROOT_ORGANIZATION_ID,
            orgScope: "all_orgs",
          },
        ),
      ).rejects.toMatchObject({ statusCode: 409, messageKey: "order_desk.hold_not_active" });
    } finally {
      spy.mockRestore();
    }

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.status).toBe("RELEASED");
    expect(after.expiresAt.getTime()).toBe(before.expiresAt.getTime());
    expect(after.extensionCount).toBe(before.extensionCount);
  });
});
