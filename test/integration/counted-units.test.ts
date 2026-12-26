import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { transitionOrder } = await import("../../src/services/order/workflow/transition.service.js");
const {
  holdCartForCheckout,
  releaseOrderReservationForProduct,
  reserveManyAtomic,
  reserveManyForOrder,
  releaseHoldById,
  sellPieceToOrder,
  settleOrderSaleReturned,
} = await import("../../src/repositories/cart/reservation.repository.js");
const { addLineToOrder, removeLineFromOrder } =
  await import("../../src/services/order/order-edit.service.js");
const { adjustUnitStock } = await import("../../src/services/inventory/stock-adjust.service.js");
const { rootAccess, rootReach } = await import("../helpers/access.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");

await composeFirstParty();

/**
 * A counted unit is held and sold by quantity (#8: F-092).
 *
 * Before, a unit with a count was moved like a one-of-one piece: one cart's
 * hold took the whole unit off sale, and one sale of any quantity wrote −1 and
 * sold it out.
 */
describe("a counted unit (#8: F-092)", () => {
  const SYSTEM = { kind: "system", reason: "test" } as const;
  const LATER = () => new Date(Date.now() + 24 * 3_600_000);
  let seq = 0;

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
  });

  /** A product whose one unit counts `quantity` on the shelf. */
  async function countedProduct(quantity: number, serials = 0) {
    seq += 1;
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Counted ${seq}`,
        slug: `counted-${seq}`,
        status: "PUBLISHED",
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
    const { id } = await ensureImplicitUnit(entry.id);
    const unit = await prisma.productUnit.update({
      where: { id },
      data: { tracksQuantity: true, quantity, availability: "in_stock" },
    });
    for (let n = 1; n <= serials; n++) {
      await prisma.inventoryItem.create({
        data: {
          productUnitId: unit.id,
          organizationId: unit.organizationId,
          serial: `SN-CNT-${seq}-${n}`,
          state: "AVAILABLE",
          acquiredAt: new Date(Date.UTC(2026, 0, n)),
        },
      });
    }
    return { entry, unit };
  }

  async function orderOf(entryId: string, quantity: number) {
    seq += 1;
    return prisma.order.create({
      data: {
        orderNumber: `DEMO-CNT-${seq}`,
        email: `buyer${seq}@x.com`,
        paymentIntentId: `pi_cnt_${seq}`,
        subtotalCents: 1000 * quantity,
        totalCents: 1000 * quantity,
        netCents: 820 * quantity,
        vatCents: 180 * quantity,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: {
          create: [{ productEntryId: entryId, title: "Counted", unitPriceCents: 1000, quantity }],
        },
      },
    });
  }

  const unit = (id: string) => prisma.productUnit.findUniqueOrThrow({ where: { id } });
  const moved = async (unitId: string, kind: string) =>
    (
      await prisma.stockMovement.aggregate({
        where: { productUnitId: unitId, kind },
        _sum: { quantity: true },
      })
    )._sum.quantity ?? 0;

  it("🔴 two carts hold two each of five; a third wanting two of the one left is refused", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => prisma.cart.create({ data: {} })));
    const two = [{ productEntryId: entry.id, quantity: 2 }];

    expect(await reserveManyAtomic(two, a!.id, LATER())).toBeNull();
    expect(await reserveManyAtomic(two, b!.id, LATER())).toBeNull();
    expect((await unit(u.id)).availability).toBe("in_stock");
    expect(await reserveManyAtomic(two, c!.id, LATER())).toBe(entry.id);

    const holds = await prisma.reservation.findMany({ where: { productUnitId: u.id } });
    expect(holds.map((h) => [h.status, h.quantity])).toEqual([
      ["ACTIVE", 2],
      ["ACTIVE", 2],
    ]);
  });

  it("a unit fully held shows reserved, and is back in stock when a hold lets go", async () => {
    const { entry, unit: u } = await countedProduct(3);
    const cart = await prisma.cart.create({ data: {} });
    expect(
      await reserveManyAtomic([{ productEntryId: entry.id, quantity: 3 }], cart.id, LATER()),
    ).toBeNull();
    expect((await unit(u.id)).availability).toBe("reserved");

    const [hold] = await prisma.reservation.findMany({ where: { cartId: cart.id } });
    expect(await releaseHoldById(hold!.id)).toBe(true);
    expect((await unit(u.id)).availability).toBe("in_stock");
    expect((await unit(u.id)).quantity).toBe(3);
  });

  it("🔴 a line of three sells three, and a cancellation brings the three back", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const order = await orderOf(entry.id, 3);
    expect(
      await reserveManyForOrder([{ productEntryId: entry.id, quantity: 3 }], order.id, LATER()),
    ).toBeNull();

    await transitionOrder(order.id, "paid", SYSTEM);
    expect(await moved(u.id, "sold_out")).toBe(-3);
    expect(await unit(u.id)).toMatchObject({ quantity: 2, availability: "in_stock" });
    const rows = await prisma.reservation.findMany({ where: { orderId: order.id } });
    expect(rows.map((r) => [r.status, r.quantity])).toEqual([["CONSUMED", 3]]);

    await transitionOrder(order.id, "cancelled", SYSTEM, {
      confirm: true,
      skipEffectKeys: ["pre.refund_payment"],
    });
    expect(await moved(u.id, "returned_in")).toBe(3);
    expect(await unit(u.id)).toMatchObject({ quantity: 5, availability: "in_stock" });
  });

  it("🔴 the last pieces sell out the unit; a sale beyond the count is refused whole", async () => {
    const { entry, unit: u } = await countedProduct(4);
    const first = await orderOf(entry.id, 4);
    const second = await orderOf(entry.id, 1);

    await transitionOrder(first.id, "paid", SYSTEM);
    expect(await unit(u.id)).toMatchObject({ quantity: 0, availability: "sold" });

    expect(await sellPieceToOrder(second.id, { productEntryId: entry.id, quantity: 1 })).toBe(
      false,
    );
    expect(await moved(u.id, "sold_out")).toBe(-4);
  });

  it("🔴 a sale covers what its hold does not from what is free, and leaves other holds whole", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const other = await prisma.cart.create({ data: {} });
    expect(
      await reserveManyAtomic([{ productEntryId: entry.id, quantity: 2 }], other.id, LATER()),
    ).toBeNull();
    const order = await orderOf(entry.id, 3);
    expect(
      await reserveManyForOrder([{ productEntryId: entry.id, quantity: 1 }], order.id, LATER()),
    ).toBeNull();

    // Held 1, wants 3: the other 2 come from the 2 nobody holds.
    expect(await sellPieceToOrder(order.id, { productEntryId: entry.id, quantity: 3 })).toBe(true);
    expect(await unit(u.id)).toMatchObject({ quantity: 2, availability: "reserved" });
    const others = await prisma.reservation.findMany({ where: { cartId: other.id } });
    expect(others.map((h) => [h.status, h.quantity])).toEqual([["ACTIVE", 2]]);

    // One more would take what the other cart holds.
    const late = await orderOf(entry.id, 1);
    expect(await sellPieceToOrder(late.id, { productEntryId: entry.id, quantity: 1 })).toBe(false);
  });

  it("🔴 two orders after three of five at once: one is sold, the other refused", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const [a, b] = await Promise.all([orderOf(entry.id, 3), orderOf(entry.id, 3)]);
    const results = await Promise.all(
      [a!, b!].map((order) =>
        prisma.$transaction((tx) =>
          sellPieceToOrder(order.id, { productEntryId: entry.id, quantity: 3 }, tx),
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await unit(u.id)).quantity).toBe(2);
  });

  it("a serial-tracked count sells its oldest pieces and a cancellation returns those same pieces", async () => {
    const { entry, unit: u } = await countedProduct(3, 3);
    const order = await orderOf(entry.id, 2);

    await transitionOrder(order.id, "paid", SYSTEM);
    const states = async () =>
      (
        await prisma.inventoryItem.findMany({
          where: { productUnitId: u.id },
          orderBy: { acquiredAt: "asc" },
        })
      ).map((item) => item.state);
    expect(await states()).toEqual(["SOLD", "SOLD", "AVAILABLE"]);
    const [line] = await prisma.orderLine.findMany({ where: { orderId: order.id } });
    expect(line!.inventoryItemId).not.toBeNull();

    await transitionOrder(order.id, "cancelled", SYSTEM, {
      confirm: true,
      skipEffectKeys: ["pre.refund_payment"],
    });
    expect(await states()).toEqual(["AVAILABLE", "AVAILABLE", "AVAILABLE"]);
    expect((await unit(u.id)).quantity).toBe(3);
  });

  it("🔴 checkout holds the line's quantity beside another cart's hold, and refuses more than is free", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const [a, b] = await Promise.all([1, 2].map(() => prisma.cart.create({ data: {} })));
    const three = [{ productEntryId: entry.id, quantity: 3 }];

    expect(await holdCartForCheckout(three, a!.id, LATER(), true)).toBeNull();
    // Two left free: three more is refused, two is held.
    expect(await holdCartForCheckout(three, b!.id, LATER(), true)).toBe(entry.id);
    expect(
      await holdCartForCheckout([{ productEntryId: entry.id, quantity: 2 }], b!.id, LATER(), true),
    ).toBeNull();
    expect((await unit(u.id)).availability).toBe("reserved");
  });

  it("🔴 two carts after three of five at once: one holds them, the other is refused", async () => {
    const { entry } = await countedProduct(5);
    const [a, b] = await Promise.all([1, 2].map(() => prisma.cart.create({ data: {} })));
    const three = [{ productEntryId: entry.id, quantity: 3 }];
    const results = await Promise.all(
      [a!, b!].map((cart) => reserveManyAtomic(three, cart.id, LATER())),
    );
    expect(results.filter((r) => r === null)).toHaveLength(1);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("🔴 removing a draft line lets go of its quantity and leaves the draft's other line held", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const draft = await orderOf(entry.id, 2);
    const piece = { productEntryId: entry.id, quantity: 2 };
    expect(
      await reserveManyForOrder([piece, { ...piece, quantity: 1 }], draft.id, LATER()),
    ).toBeNull();

    expect(await releaseOrderReservationForProduct(draft.id, piece)).toBe(true);
    const left = await prisma.reservation.findMany({
      where: { orderId: draft.id, status: "ACTIVE" },
    });
    expect(left.reduce((sum, h) => sum + h.quantity, 0)).toBe(1);
    expect((await unit(u.id)).availability).toBe("in_stock");
  });

  it("🔴 a line added to a paid order sells its quantity, and removing it brings that back", async () => {
    const { entry, unit: u } = await countedProduct(6);
    const order = await orderOf(entry.id, 1);
    await transitionOrder(order.id, "paid", SYSTEM);
    expect((await unit(u.id)).quantity).toBe(5);

    await addLineToOrder(
      order.id,
      {
        productEntryId: entry.id,
        title: "Counted",
        unitPriceCents: 1000,
        quantity: 3,
        kind: "PHYSICAL",
      },
      rootReach(),
      { capabilities: new Set(["order_discounts:manage"]) },
    );
    expect((await unit(u.id)).quantity).toBe(2);

    const added = await prisma.orderLine.findFirstOrThrow({
      where: { orderId: order.id, quantity: 3 },
    });
    await removeLineFromOrder(order.id, added.id, rootReach());
    expect(await unit(u.id)).toMatchObject({ quantity: 5, availability: "in_stock" });
  });

  it("🔴 the stop-sell threshold and a retired unit refuse a hold of a counted unit", async () => {
    const { entry, unit: u } = await countedProduct(5);
    await prisma.productUnit.update({ where: { id: u.id }, data: { stopSellThreshold: 2 } });
    const cart = await prisma.cart.create({ data: {} });
    // Five, kept at two: three may go, four may not.
    expect(
      await reserveManyAtomic([{ productEntryId: entry.id, quantity: 4 }], cart.id, LATER()),
    ).toBe(entry.id);
    expect(
      await reserveManyAtomic([{ productEntryId: entry.id, quantity: 3 }], cart.id, LATER()),
    ).toBeNull();

    const retired = await countedProduct(5);
    await prisma.productUnit.update({
      where: { id: retired.unit.id },
      data: { retiredAt: new Date() },
    });
    const other = await prisma.cart.create({ data: {} });
    expect(
      await reserveManyAtomic(
        [{ productEntryId: retired.entry.id, quantity: 1 }],
        other.id,
        LATER(),
      ),
    ).toBe(retired.entry.id);
  });

  it("🔴 what a claim brought back is not given back again when the order is cancelled", async () => {
    const { entry, unit: u } = await countedProduct(5);
    const order = await orderOf(entry.id, 3);
    await transitionOrder(order.id, "paid", SYSTEM);
    expect((await unit(u.id)).quantity).toBe(2);

    // A claim accepted two of the three and booked them back (its own movement).
    await prisma.$transaction(async (tx) => {
      await tx.productUnit.update({ where: { id: u.id }, data: { quantity: { increment: 2 } } });
      await settleOrderSaleReturned(tx, order.id, u.id, 2);
    });

    await transitionOrder(order.id, "cancelled", SYSTEM, {
      confirm: true,
      skipEffectKeys: ["pre.refund_payment"],
    });
    expect((await unit(u.id)).quantity).toBe(5);
  });

  it("🔴 a delivery to a fully held unit puts it back on offer", async () => {
    const { entry, unit: u } = await countedProduct(2);
    const cart = await prisma.cart.create({ data: {} });
    expect(
      await reserveManyAtomic([{ productEntryId: entry.id, quantity: 2 }], cart.id, LATER()),
    ).toBeNull();
    expect((await unit(u.id)).availability).toBe("reserved");

    const actor = await prisma.user.create({ data: { email: `stock-${seq}@x.com` } });
    await adjustUnitStock(u.id, { quantity: 3, reasonKey: "delivery" }, rootAccess(), actor.id);
    expect(await unit(u.id)).toMatchObject({ quantity: 5, availability: "in_stock" });
  });
});
