import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setFeature, makeProduct, openGuestCart, readCart } =
  await import("./_fixtures.js");

/**
 * Swapping a line to another unit of its product (`PATCH /cart/lines/{lineKey}`
 * with `productUnitId`): the size M becomes an L in one request, through the
 * checks an add makes, and a refused swap leaves the line and its hold alone.
 */
describe("PATCH /cart/lines/{lineKey} with productUnitId — a line swapped to another size", () => {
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

  const piece = async () =>
    (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } })).id;
  async function shirt(
    slug: string,
    sizes: Record<string, Partial<{ availability: string; quantity: number }>>,
  ) {
    const product = await makeProduct(slug, 2_000);
    const { translationGroupId } = await prisma.entry.findUniqueOrThrow({
      where: { id: product.id },
    });
    const units: Record<string, string> = {};
    for (const [size, extra] of Object.entries(sizes)) {
      const { quantity, ...rest } = extra;
      units[size] = (
        await prisma.productUnit.create({
          data: {
            organizationId: ROOT_ORGANIZATION_ID,
            translationGroupId,
            optionValues: { size },
            optionSignature: `size=${size}`,
            isImplicit: false,
            unitOfMeasureId: await piece(),
            ...(quantity !== undefined ? { tracksQuantity: true, quantity } : {}),
            ...rest,
          },
        })
      ).id;
    }
    return { productId: product.id, units };
  }
  const add = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({ method: "POST", url: "/cart/lines", headers: { cookie }, payload });
  const patch = (cookie: string, lineKey: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: `/cart/lines/${lineKey}`, headers: { cookie }, payload });
  const lines = async (cookie: string) =>
    (
      (await readCart(app, cookie)).json() as {
        cart: { lines: { lineKey: string; quantity: number }[] };
      }
    ).cart.lines;

  it("S10 200 — 🔴 the M becomes an L: one line, the L's key, the same quantity; the M's hold goes", async () => {
    const { productId, units } = await shirt("tee", { M: { quantity: 5 }, L: { quantity: 5 } });
    const cookie = await openGuestCart(app);
    expect((await add(cookie, { productId, productUnitId: units.M, quantity: 2 })).statusCode).toBe(
      201,
    );
    const cart = await prisma.cart.findFirstOrThrow();
    await prisma.reservation.create({
      data: {
        productEntryId: productId,
        productUnitId: units.M!,
        exclusive: false,
        quantity: 2,
        cartId: cart.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const res = await patch(cookie, units.M!, { productUnitId: units.L });
    expect(res.statusCode, res.body).toBe(200);
    expect(await lines(cookie)).toMatchObject([{ lineKey: units.L, quantity: 2 }]);
    expect(await prisma.cartLine.findMany({ select: { productUnitId: true } })).toEqual([
      { productUnitId: units.L },
    ]);
    expect(await prisma.reservation.count({ where: { cartId: cart.id, status: "ACTIVE" } })).toBe(
      0,
    );
  });

  it("S11 200 — a swap with a quantity takes both", async () => {
    const { productId, units } = await shirt("tee", { M: { quantity: 5 }, L: { quantity: 5 } });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M });
    expect(
      (await patch(cookie, units.M!, { productUnitId: units.L, quantity: 3 })).statusCode,
    ).toBe(200);
    expect(await lines(cookie)).toMatchObject([{ lineKey: units.L, quantity: 3 }]);
  });

  it("S12 409 — 🔴 the L is sold out: refused as an add of it is, and the M and its hold stay", async () => {
    const { productId, units } = await shirt("tee", { M: {}, L: { availability: "sold" } });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M });
    const cart = await prisma.cart.findFirstOrThrow();
    await prisma.reservation.create({
      data: {
        productEntryId: productId,
        productUnitId: units.M!,
        cartId: cart.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    const res = await patch(cookie, units.M!, { productUnitId: units.L });
    expectError(res, 409, "CONFLICT");
    expect((res.json() as { error: { key: string } }).error.key).toBe(
      "cart.piece_no_longer_available",
    );
    expect(await lines(cookie)).toMatchObject([{ lineKey: units.M, quantity: 1 }]);
    expect(await prisma.reservation.count({ where: { cartId: cart.id, status: "ACTIVE" } })).toBe(
      1,
    );
  });

  it("S13 409 — more of the L than it has free: the add's refusal, no number, the M stays", async () => {
    const { productId, units } = await shirt("tee", { M: { quantity: 5 }, L: { quantity: 1 } });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M, quantity: 3 });
    const res = await patch(cookie, units.M!, { productUnitId: units.L });
    expect((res.json() as { error: { key: string } }).error.key).toBe("cart.quantity_unavailable");
    expect(res.body).not.toMatch(/\b1\b.*free|available: 1/);
    expect(await lines(cookie)).toMatchObject([{ lineKey: units.M, quantity: 3 }]);
  });

  it("S14 409 — the L is already a line: its key, and nothing changes", async () => {
    const { productId, units } = await shirt("tee", { M: {}, L: {} });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M });
    await add(cookie, { productId, productUnitId: units.L });
    const res = await patch(cookie, units.M!, { productUnitId: units.L });
    expectError(res, 409, "CONFLICT");
    const { error } = res.json() as { error: { key: string; details?: { lineKey?: string } } };
    expect(error).toMatchObject({
      key: "cart.piece_already_in_cart",
      details: { lineKey: units.L },
    });
    expect(await prisma.cartLine.count()).toBe(2);
  });

  it("S15 404 — a unit of another product, or a retired one: the add's 404, the M stays", async () => {
    const { productId, units } = await shirt("tee", { M: {}, L: {} });
    const other = await shirt("cap", { M: {} });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M });
    expectError(await patch(cookie, units.M!, { productUnitId: other.units.M }), 404, "NOT_FOUND");
    await prisma.productUnit.update({ where: { id: units.L }, data: { retiredAt: new Date() } });
    expectError(await patch(cookie, units.M!, { productUnitId: units.L }), 404, "NOT_FOUND");
    expect(await lines(cookie)).toMatchObject([{ lineKey: units.M }]);
  });

  it("S16 400 — an empty body names nothing to change; an unknown line is 404", async () => {
    const { productId, units } = await shirt("tee", { M: {}, L: {} });
    const cookie = await openGuestCart(app);
    await add(cookie, { productId, productUnitId: units.M });
    expectValidationError(await patch(cookie, units.M!, {}));
    expectError(await patch(cookie, "no-such-line", { productUnitId: units.L }), 404, "NOT_FOUND");
  });
});
