import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const cartFx = await import("./_fixtures.js");
const checkoutFx = await import("../checkout/_fixtures.js");
const { mergeGuestIntoUser, takeOrderOutOfCart } =
  await import("../../../src/repositories/cart/cart.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

interface Line {
  productId: string;
  lineKey: string;
  quantity: number;
  unitPriceMinor: number;
}
interface Cart {
  lines: Line[];
  saved: Line[];
  money: { subtotalMinor: number; totalMinor: number };
}
const cartOf = (res: { json: () => unknown }) => (res.json() as { cart: Cart }).cart;
const keyOf = (res: { json: () => unknown }) =>
  (res.json() as { error: { key: string } }).error.key;

/**
 * Save for later: a line set aside in the cart, out of the basket.
 *
 * 🔴 The property is that a saved line is in NOTHING the basket does: no
 * money, no coupon, no hold, no checkout, no abandoned-basket reminder. The
 * cart answers it in `saved`, at today's price. Bringing it back is an add of
 * it, with every refusal an add has.
 */
describe("PATCH /cart/lines/{lineKey} `saved` — save a line for later", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await cartFx.setFeature("cart", true);
    await cartFx.seedShop();
  });

  const patch = (cookie: string, lineKey: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "PATCH",
      url: `/cart/lines/${lineKey}`,
      headers: { cookie },
      payload,
    });

  async function basketOfTwo() {
    const lamp = await cartFx.makeProduct("lamp", 10_000);
    const vase = await cartFx.makeProduct("vase", 4_000);
    const cookie = await cartFx.openGuestCart(app);
    await cartFx.addLine(app, cookie, lamp.id);
    await cartFx.addLine(app, cookie, vase.id);
    return { cookie, lamp: lamp.id, vase: vase.id };
  }

  it("S1 200 — 🔴 a saved line leaves the basket and its money, and is answered in `saved`", async () => {
    const { cookie, lamp, vase } = await basketOfTwo();
    const res = await patch(cookie, vase, { saved: true });
    expect(res.statusCode).toBe(200);
    const cart = cartOf(res);
    expect(cart.lines.map((line) => line.productId)).toEqual([lamp]);
    expect(cart.saved).toMatchObject([{ productId: vase, lineKey: vase, unitPriceMinor: 4_000 }]);
    expect(cart.money.subtotalMinor).toBe(10_000);
    expect(cart.money.totalMinor).toBe(10_000);
    // And a read says the same, so it is the row and not the answer.
    const read = cartOf(await cartFx.readCart(app, cookie));
    expect(read.saved.map((line) => line.productId)).toEqual([vase]);
    expect(read.money.subtotalMinor).toBe(10_000);
  });

  it("S2 200 — bringing it back puts it in the basket at today's price", async () => {
    const { cookie, vase } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: vase } });
    await prisma.entry.update({
      where: { id: vase },
      data: { data: { ...(entry.data as object), price_cents: 5_000 } },
    });
    const res = await patch(cookie, vase, { saved: false });
    expect(res.statusCode).toBe(200);
    const cart = cartOf(res);
    expect(cart.saved).toEqual([]);
    expect(cart.lines.find((line) => line.productId === vase)?.unitPriceMinor).toBe(5_000);
    expect(cart.money.subtotalMinor).toBe(15_000);
  });

  it("S3 201 — adding a unit that is saved brings it back rather than refusing it", async () => {
    const { cookie, vase } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const res = await cartFx.addLine(app, cookie, vase);
    expect(res.statusCode).toBe(201);
    expect(cartOf(res).saved).toEqual([]);
    expect(cartOf(res).lines.map((line) => line.productId)).toContain(vase);
    expect(await prisma.cartLine.count({ where: { productEntryId: vase } })).toBe(1);
  });

  it("S4 409 — a piece sold while it sat saved is refused on the way back, and stays saved", async () => {
    const { cookie, vase } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: vase } });
    await prisma.entry.update({
      where: { id: vase },
      data: { data: { ...(entry.data as object), availability: "sold" } },
    });
    expectError(await patch(cookie, vase, { saved: false }), 409);
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: vase } });
    expect(row.saved).toBe(true);
    // Not shown while it cannot be bought, and not deleted either.
    expect(cartOf(await cartFx.readCart(app, cookie)).saved).toEqual([]);
    expect(await prisma.cartLine.count({ where: { productEntryId: vase } })).toBe(1);
  });

  it("S5 200 — asking for what the line already is changes nothing", async () => {
    const { cookie, vase } = await basketOfTwo();
    const res = await patch(cookie, vase, { saved: false });
    expect(res.statusCode).toBe(200);
    expect(cartOf(res).lines).toHaveLength(2);
    await patch(cookie, vase, { saved: true });
    expect(cartOf(await patch(cookie, vase, { saved: true })).saved).toHaveLength(1);
  });

  it("S6 400/404 — `saved` alone; an unknown line; a saved line's quantity is not the basket's", async () => {
    const { cookie, vase } = await basketOfTwo();
    expect((await patch(cookie, vase, { saved: true, quantity: 2 })).statusCode).toBe(400);
    expect((await patch(cookie, vase, { saved: "yes" })).statusCode).toBe(400);
    const unknown = await patch(cookie, "no-such-line", { saved: true });
    expectError(unknown, 404);
    expect(keyOf(unknown)).toBe("cart.line_not_found");
    await patch(cookie, vase, { saved: true });
    const quantity = await patch(cookie, vase, { quantity: 2 });
    expectError(quantity, 404);
    expect(keyOf(quantity)).toBe("cart.line_not_found");
  });

  it("S7 200 — 🔴 saving a line releases the hold `POST /cart/reserve` placed for it", async () => {
    const { cookie, vase, lamp } = await basketOfTwo();
    const reserved = await app.inject({
      method: "POST",
      url: "/cart/reserve",
      headers: { cookie },
    });
    expect(reserved.statusCode).toBe(200);
    expect(
      await prisma.reservation.count({ where: { productEntryId: vase, status: "ACTIVE" } }),
    ).toBe(1);
    await patch(cookie, vase, { saved: true });
    expect(
      await prisma.reservation.count({ where: { productEntryId: vase, status: "ACTIVE" } }),
    ).toBe(0);
    expect(
      await prisma.reservation.count({ where: { productEntryId: lamp, status: "ACTIVE" } }),
    ).toBe(1);
  });

  it("S8 — a reserve holds the basket only; a cart of saved lines alone has nothing to reserve", async () => {
    const { cookie, vase, lamp } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } });
    expect(await prisma.reservation.count({ where: { productEntryId: vase } })).toBe(0);
    await patch(cookie, lamp, { saved: true });
    expectError(
      await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } }),
      409,
    );
  });

  it("S9 — the removal of a product takes its saved line too", async () => {
    const { cookie, vase } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const res = await app.inject({
      method: "DELETE",
      url: `/cart/lines/${vase}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(cartOf(res).saved).toEqual([]);
    expect(await prisma.cartLine.count({ where: { productEntryId: vase } })).toBe(0);
  });

  it("S13 — 🔴 a paid order takes the basket's lines out, never a saved one, and a basket of saved lines alone is empty", async () => {
    const { cookie, vase, lamp } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const cart = await prisma.cart.findFirstOrThrow();
    await prisma.cart.update({ where: { id: cart.id }, data: { giftPackaging: true, note: "x" } });
    // An order that bought both products, as one placed before the vase was saved would have.
    await prisma.$transaction((tx) =>
      takeOrderOutOfCart(
        cart.id,
        {
          id: "order-none",
          lines: [
            { productEntryId: lamp, productUnitId: null },
            { productEntryId: vase, productUnitId: null },
          ],
        },
        tx,
      ),
    );
    const left = await prisma.cartLine.findMany({ select: { productEntryId: true, saved: true } });
    expect(left).toEqual([{ productEntryId: vase, saved: true }]);
    const after = await prisma.cart.findUniqueOrThrow({ where: { id: cart.id } });
    expect(after).toMatchObject({ giftPackaging: false, note: null });
  });

  it("S10 — signing in carries a guest's saved line across, still saved", async () => {
    const { cookie, vase, lamp } = await basketOfTwo();
    await patch(cookie, vase, { saved: true });
    const user = await prisma.user.create({ data: { email: "saver@example.test" } });
    const merged = await mergeGuestIntoUser(
      cookie.replace("cart_token=", ""),
      user.id,
      ROOT_ORGANIZATION_ID,
    );
    expect(merged.lines.map((line) => line.productEntryId)).toEqual([lamp]);
    expect(merged.savedLines?.map((line) => line.productEntryId)).toEqual([vase]);
  });
});

describe("POST /checkout/ — a saved line is not bought", () => {
  let app: FastifyInstance;
  let shop: Awaited<ReturnType<typeof checkoutFx.seedShop>>;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await checkoutFx.seedShop();
    await checkoutFx.setSetting("checkout_guest_enabled", true);
  });

  const checkout = (cookie: string) =>
    app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      remoteAddress: "198.51.100.77",
      payload: {
        shippingMethodId: shop.homeMethodId,
        address: checkoutFx.ADDRESS,
        email: "saver@example.com",
        consentAccepted: true,
      },
    });

  it("S11 201 — 🔴 the order holds the basket only, and the saved line stays in the cart", async () => {
    const { cookie, productId: lamp } = await checkoutFx.guestCartWith(app, "lamp", 10_000);
    const vase = await checkoutFx.makeProduct("vase", 4_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: vase.id },
    });
    await app.inject({
      method: "PATCH",
      url: `/cart/lines/${vase.id}`,
      headers: { cookie },
      payload: { saved: true },
    });

    const res = await checkout(cookie);
    expect(res.statusCode).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: (res.json() as { order: { id: string } }).order.id },
      include: { lines: true },
    });
    expect(order.lines.map((line) => line.productEntryId)).toEqual([lamp]);
    expect(await prisma.reservation.count({ where: { productEntryId: vase.id } })).toBe(0);
    // The saved one is still there, saved. (What was bought leaves the basket
    // when the order is paid, F-130, not at checkout.)
    const left = await prisma.cartLine.findMany({
      select: { productEntryId: true, saved: true },
      orderBy: { saved: "asc" },
    });
    expect(left).toEqual([
      { productEntryId: lamp, saved: false },
      { productEntryId: vase.id, saved: true },
    ]);
  });

  it("S12 400 — a cart holding only saved lines is empty to checkout", async () => {
    const { cookie, productId } = await checkoutFx.guestCartWith(app, "lamp", 10_000);
    await app.inject({
      method: "PATCH",
      url: `/cart/lines/${productId}`,
      headers: { cookie },
      payload: { saved: true },
    });
    const res = await checkout(cookie);
    expectError(res, 400);
    expect(keyOf(res)).toBe("cart.empty");
    expect(await prisma.order.count()).toBe(0);
  });
});
