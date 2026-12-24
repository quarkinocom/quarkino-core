import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { makeCoupon } from "../../helpers/coupons.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setFeature, makeProduct, openGuestCart, addLine, readCart } =
  await import("./_fixtures.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");

/** A cart line as this suite reads it: the quantity fields beside the old ones. */
interface QuantityLine {
  productId: string;
  lineKey: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}
const linesOf = (res: { json: () => unknown }) =>
  (res.json() as { cart: { lines: QuantityLine[] } }).cart.lines;

/**
 * A cart line's quantity (#246).
 *
 * ## The money bug this starts from
 *
 * `cart_lines.quantity` has existed since M38 and the order composer has always
 * multiplied by it, but the cart's own money summed `unitPriceMinor` once per
 * line, and the coupon context handed the engine a unit price where it expects
 * the whole line. A line of three cost one on the cart page and three at
 * checkout. The first describe writes the quantity on the row, below every door
 * that sets it, so it pins the arithmetic whatever route put the number there.
 *
 * ## What may be more than one
 *
 * Only a COUNTED unit (`tracksQuantity`), and only as many as other baskets and
 * orders do not hold, less the stop-sell threshold. A single piece is one or
 * nothing. The refusal names no number: how much a shop has is not said.
 */
describe("GET /cart/ — the money follows each line's quantity", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await setFeature("coupons", true);
    await seedShop();
  });

  it("a line of 3 costs three times its unit price, in the subtotal, the total and the line", async () => {
    const { productId } = await countedProduct("counted", 10_000, 20);
    const cookie = await openGuestCart(app);
    expect((await addLine(app, cookie, productId)).statusCode).toBe(201);
    await prisma.cartLine.updateMany({
      where: { productEntryId: productId },
      data: { quantity: 3 },
    });

    const res = await readCart(app, cookie);
    expect(res.statusCode).toBe(200);
    const { cart } = res.json() as CartBody;
    expect(cart.money.subtotalMinor).toBe(30_000);
    expect(cart.money.totalMinor).toBe(30_000);
    expect(linesOf(res)).toMatchObject([
      {
        productId,
        lineKey: productId,
        quantity: 3,
        unitPriceMinor: 10_000,
        lineTotalMinor: 30_000,
      },
    ]);
  });

  it("a coupon sees the whole line: a minimum met only by the quantity applies", async () => {
    const { productId } = await countedProduct("counted", 10_000, 20);
    await makeCoupon({
      data: {
        code: "OVER25",
        rules: [
          { type: "MIN_TOTAL", config: { cents: 25_000 } },
          { type: "PERCENTAGE", config: { percent: 10 } },
        ],
      },
    });
    const cookie = await openGuestCart(app);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId, quantity: 3 },
    });

    const res = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "OVER25" },
    });
    expect(res.statusCode).toBe(200);
    const { cart } = res.json() as CartBody;
    expect(cart.coupons).toMatchObject([{ code: "OVER25", discountMinor: 3_000 }]);
    expect(cart.money).toMatchObject({
      subtotalMinor: 30_000,
      discountMinor: 3_000,
      totalMinor: 27_000,
    });
  });

  async function countedProduct(slug: string, priceCents: number, stock: number) {
    return counted(slug, priceCents, stock);
  }
});

describe("PATCH /cart/lines/{lineKey} — a line's quantity, and POST /cart/lines with one", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const add = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/cart/lines", headers: { cookie }, payload });
  const patch = (cookie: string, lineKey: string, quantity: number) =>
    app.inject({
      method: "PATCH",
      url: `/cart/lines/${lineKey}`,
      headers: { cookie },
      payload: { quantity },
    });

  it("adds 4 of a counted unit in one request; the row and the answer agree", async () => {
    const { productId } = await counted("bolts", 2_500, 10);
    const cookie = await openGuestCart(app);

    const res = await add(cookie, { productId, quantity: 4 });
    expect(res.statusCode).toBe(201);
    expect(linesOf(res)).toMatchObject([
      { lineKey: productId, quantity: 4, lineTotalMinor: 10_000 },
    ]);
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: productId } });
    expect(row.quantity).toBe(4);
  });

  it("a line added without a quantity is 1, and says so", async () => {
    const product = await makeProduct("piece", 7_000);
    const cookie = await openGuestCart(app);
    const res = await addLine(app, cookie, product.id);
    expect(linesOf(res)).toMatchObject([
      { lineKey: product.id, quantity: 1, lineTotalMinor: 7_000 },
    ]);
  });

  it("more than one of a single piece is a 409 that names no number, and nothing is added", async () => {
    const product = await makeProduct("one-of-one", 7_000);
    const cookie = await openGuestCart(app);

    const res = await add(cookie, { productId: product.id, quantity: 2 });
    expectError(res, 409, "CONFLICT");
    expect((res.json() as { error: { key: string } }).error.key).toBe("cart.quantity_unavailable");
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("asking for more than is free is a 409; the stop-sell threshold stays on the shelf", async () => {
    const { productId, unitId } = await counted("low", 1_000, 5);
    await prisma.productUnit.update({ where: { id: unitId }, data: { stopSellThreshold: 2 } });
    const cookie = await openGuestCart(app);

    const over = await add(cookie, { productId, quantity: 4 });
    expect((over.json() as { error: { key: string } }).error.key).toBe("cart.quantity_unavailable");
    expect((await add(cookie, { productId, quantity: 3 })).statusCode).toBe(201);
  });

  it("another basket's hold leaves less room; this basket's own hold does not count against it", async () => {
    const { productId, unitId } = await counted("held", 1_000, 5);
    const other = await prisma.cart.create({ data: { token: "other-basket" } });
    await prisma.reservation.create({
      data: {
        productEntryId: productId,
        productUnitId: unitId,
        exclusive: false,
        quantity: 3,
        cartId: other.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    const cookie = await openGuestCart(app);

    expect((await add(cookie, { productId, quantity: 3 })).statusCode).toBe(409);
    expect((await add(cookie, { productId, quantity: 2 })).statusCode).toBe(201);
  });

  it("a second add of the same unit is the 409 it was, now carrying the line's key", async () => {
    const { productId } = await counted("again", 1_000, 5);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId });

    const res = await add(cookie, { productId });
    expectError(res, 409, "CONFLICT");
    const { error } = res.json() as { error: { key: string; details?: { lineKey?: string } } };
    expect(error.key).toBe("cart.piece_already_in_cart");
    expect(error.details?.lineKey).toBe(productId);
    expect(await prisma.cartLine.count()).toBe(1);
  });

  it("PATCH sets the quantity, and the next read says the same", async () => {
    const { productId } = await counted("patch", 1_000, 10);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId });

    const res = await patch(cookie, productId, 6);
    expect(res.statusCode).toBe(200);
    expect(linesOf(res)).toMatchObject([{ quantity: 6, lineTotalMinor: 6_000 }]);
    expect(linesOf(await readCart(app, cookie))).toMatchObject([{ quantity: 6 }]);
  });

  it("PATCH to 0 removes the line, as the delete does", async () => {
    const { productId } = await counted("zero", 1_000, 10);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, quantity: 2 });

    const res = await patch(cookie, productId, 0);
    expect(res.statusCode).toBe(200);
    expect(linesOf(res)).toEqual([]);
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("PATCH above what is free is a 409 and leaves the line as it was", async () => {
    const { productId } = await counted("cap", 1_000, 3);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, quantity: 2 });

    const res = await patch(cookie, productId, 4);
    expect((res.json() as { error: { key: string } }).error.key).toBe("cart.quantity_unavailable");
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: productId } });
    expect(row.quantity).toBe(2);
  });

  it("PATCH of a key this basket does not hold is a 404, even when another basket holds it", async () => {
    const { productId } = await counted("theirs", 1_000, 3);
    const theirs = await openGuestCart(app);
    await add(theirs, { productId });
    const mine = await openGuestCart(app);

    const res = await patch(mine, productId, 2);
    expectError(res, 404, "NOT_FOUND");
    expect((res.json() as { error: { key: string } }).error.key).toBe("cart.line_not_found");
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: productId } });
    expect(row.quantity).toBe(1);
  });

  it("a changed quantity releases the line's reserve hold, which was for the old number", async () => {
    const { productId } = await counted("reserved", 1_000, 10);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, quantity: 2 });
    await setCommerceReserve(true);
    expect(
      (await app.inject({ method: "POST", url: "/cart/reserve", headers: { cookie } })).statusCode,
    ).toBe(200);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);

    await patch(cookie, productId, 5);
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(0);
  });

  it("refuses a quantity outside 0–999 at the schema, before any read", async () => {
    const cookie = await openGuestCart(app);
    expectValidationError(await patch(cookie, "anything", 1000), "quantity");
  });

  it("signing in carries a guest line's quantity; where both baskets hold the unit, the account's line stands", async () => {
    const bags = await counted("bags", 1_000, 10);
    const jars = await counted("jars", 2_000, 10);
    const guest = await openGuestCart(app);
    await add(guest, { productId: bags.productId, quantity: 3 });
    await add(guest, { productId: jars.productId, quantity: 4 });

    const user = await prisma.user.create({ data: { email: "merge-buyer@example.test" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    // The account already has jars, at its own number.
    await add(auth, { productId: jars.productId, quantity: 1 });

    const merged = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { cookie: `${auth}; ${guest}` },
    });
    expect(merged.statusCode).toBe(200);
    const lines = (merged.json() as CartBody).cart.lines as unknown as {
      productId: string;
      quantity: number;
      lineTotalMinor: number;
    }[];
    // Three bags came along as three, not as one.
    expect(lines.find((l) => l.productId === bags.productId)).toMatchObject({
      quantity: 3,
      lineTotalMinor: 3_000,
    });
    // Not summed to five: the merge never asks for stock, so it never grows a
    // line; the account's own number is the one the buyer last chose there.
    expect(lines.find((l) => l.productId === jars.productId)).toMatchObject({
      quantity: 1,
      lineTotalMinor: 2_000,
    });
  });

  it("with the cart feature off, PATCH is a 404 and the line keeps its quantity", async () => {
    const { productId } = await counted("gated", 1_000, 10);
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, quantity: 2 });
    await setFeature("cart", false);

    expect((await patch(cookie, productId, 5)).statusCode).toBe(404);
    const row = await prisma.cartLine.findFirstOrThrow({ where: { productEntryId: productId } });
    expect(row.quantity).toBe(2);
  });
});

/** A published product whose one unit is counted, with `stock` on the shelf. */
async function counted(slug: string, priceCents: number, stock: number) {
  const product = await makeProduct(slug, priceCents);
  const { id } = await ensureImplicitUnit(product.id);
  await prisma.productUnit.update({
    where: { id },
    data: { tracksQuantity: true, quantity: stock, availability: "in_stock" },
  });
  return { productId: product.id, unitId: id };
}

async function setCommerceReserve(enabled: boolean): Promise<void> {
  const { setCommerceSetting } = await import("./_fixtures.js");
  await setCommerceSetting("reserve_enabled", "BOOLEAN", enabled);
}
