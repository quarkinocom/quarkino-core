import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectGone, expectPersisted } from "../../helpers/round-trip.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setFeature, makeProduct, productType, openGuestCart, addLine, readCart } =
  await import("./_fixtures.js");

/**
 * Adding and removing cart lines (M30 T30.12, #581).
 *
 * ## A line is one PIECE, and the uniqueness is in the database
 *
 * A one-of-one piece: quantity is 1 (a counted unit may be more, P0-1, held by
 * `quantity.test.ts`) and a second add of the same
 * product is a 409, enforced by a `(cartId, productEntryId)` unique constraint
 * rather than by a read-then-decide in the service. That distinction is the
 * reason S6 asserts the duplicate through the API AND counts the rows: a check
 * written in the service would pass a single-threaded test and lose a race.
 *
 * ## Adding does not reserve, and that is not an oversight
 *
 * Two carts may hold the same in-stock piece at once; the first to
 * `POST /cart/reserve` wins it. So `POST /cart/lines` deliberately has no
 * `conflict` scenario between two carts — the contention lives one endpoint
 * over, in `reserve.test.ts`, and putting it here would test the wrong door.
 *
 * ## 🔴 The remove is idempotent, and the route only ever says 200
 *
 * `removeLineFromCart` calls `deleteMany` and ignores the count, so removing a
 * piece the cart never held is a 200 with an unchanged basket — there is no
 * `notfound` on the delete. That is defensible for a shop (a double-tapped
 * remove button must not show an error) but it is a decision, not an accident,
 * and S10 pins it so a future change has to be deliberate.
 */
describe("POST /cart/lines — add a piece to the basket", () => {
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

  const body = (res: { json: () => unknown }) => res.json() as CartBody;

  it("S1 — adding to an empty basket returns 201 and the piece is on the row", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("first", 120_000);

    const res = await addLine(app, cookie, product.id);
    expect(res.statusCode).toBe(201);
    const { cart } = body(res);
    expect(cart.lines.map((l) => l.productId)).toEqual([product.id]);

    await expectPersisted(
      "cartLine",
      { productEntryId: product.id },
      {
        cartId: cart.id,
        quantity: 1,
        unitPriceCents: 120_000,
      },
    );
  });

  it("S2 — a second, different piece joins the first rather than replacing it", async () => {
    const cookie = await openGuestCart(app);
    const a = await makeProduct("one", 50_000);
    const b = await makeProduct("two", 70_000);

    await addLine(app, cookie, a.id);
    const res = await addLine(app, cookie, b.id);

    expect(res.statusCode).toBe(201);
    const { cart } = body(res);
    expect(cart.lines.map((l) => l.productId).sort()).toEqual([a.id, b.id].sort());
    expect(cart.money.subtotalMinor).toBe(120_000);
    expect(await prisma.cartLine.count({ where: { cartId: cart.id } })).toBe(2);
  });

  it("S3 — a body with no productId is a 400 that names the field", async () => {
    const cookie = await openGuestCart(app);
    const res = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: {},
    });
    expectValidationError(res, "productId");
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("S4 — an undeclared property is refused, not silently ignored", async () => {
    const cookie = await openGuestCart(app);
    const res = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: "x", count: 99 },
    });
    // `additionalProperties: false`. `quantity` is declared since P0-1
    // (`quantity.test.ts`); a near-miss name must still be refused, or a client
    // that misspelt it would be sold one where it asked for ninety-nine.
    expectValidationError(res);
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("S5 — an unknown product, a draft one and a deleted one are all 404", async () => {
    const cookie = await openGuestCart(app);
    const contentTypeId = await productType();
    const draft = await prisma.entry.create({
      data: {
        contentTypeId,
        title: "draft",
        slug: "draft",
        status: "DRAFT",
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
    const deleted = await prisma.entry.create({
      data: {
        contentTypeId,
        title: "gone",
        slug: "gone",
        status: "PUBLISHED",
        deletedAt: new Date(),
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });

    for (const id of ["no-such-entry-id", draft.id, deleted.id]) {
      const res = await addLine(app, cookie, id);
      // 404 and never a 500 — an unpublished piece must be indistinguishable
      // from one that does not exist.
      expectError(res, 404);
    }
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("S6 — the same piece twice is a 409, and the uniqueness is the database's", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("only-one", 90_000);
    expect((await addLine(app, cookie, product.id)).statusCode).toBe(201);

    const again = await addLine(app, cookie, product.id);
    expectError(again, 409);
    // One row, not two — the 409 came from the constraint, not from a count.
    expect(await prisma.cartLine.count({ where: { productEntryId: product.id } })).toBe(1);
  });

  it("S7 — a piece that is already sold cannot be put in a basket", async () => {
    const cookie = await openGuestCart(app);
    const sold = await makeProduct("sold-out", 90_000, "sold");
    expectError(await addLine(app, cookie, sold.id), 409);
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("S8 — one basket states one currency, and the subtotal is the sum of its lines", async () => {
    // The guard `addLineToCart` carries for a two-currency basket
    // (`cart.currency_mismatch`) cannot be reached through this door: the cart
    // never passes a requested currency to `buildPriceContext`, so
    // `currency === baseCurrency` and every line resolves in the same
    // transaction currency whichever branch of the resolver produced it. See
    // the scenario document — this asserts the invariant the guard defends
    // rather than pretending to trip it.
    await prisma.currency.create({
      data: { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2, isDefault: false },
    });
    const cookie = await openGuestCart(app);
    const a = await makeProduct("piece-a", 100_000);
    const b = await makeProduct("piece-b", 40_000);
    await addLine(app, cookie, a.id);
    await addLine(app, cookie, b.id);

    const { cart } = body(await readCart(app, cookie));
    expect(cart.money.currency.code).toBe("EUR");
    expect(cart.money.subtotalMinor).toBe(140_000);
    expect(cart.money.subtotalMinor).toBe(
      cart.lines.reduce((sum, line) => sum + line.unitPriceMinor, 0),
    );
  });

  it("🔴 S9 — with the cart feature off, adding denies the endpoint exists", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("gated", 10_000);
    await setFeature("cart", false);
    expectError(await addLine(app, cookie, product.id), 404);
    expect(await prisma.cartLine.count()).toBe(0);
  });
});

describe("DELETE /cart/lines/{productId} — take a piece back out", () => {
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

  const body = (res: { json: () => unknown }) => res.json() as CartBody;
  const remove = (cookie: string, productId: string) =>
    app.inject({ method: "DELETE", url: `/cart/lines/${productId}`, headers: { cookie } });

  it("S1 — removing the only piece empties the basket and the row is gone", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("removable", 60_000);
    await addLine(app, cookie, product.id);

    const res = await remove(cookie, product.id);
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines).toEqual([]);
    expect(body(res).cart.money.subtotalMinor).toBe(0);
    await expectGone("cartLine", { productEntryId: product.id });
  });

  it("S2 — a second, different input: one of two pieces leaves and the other stays", async () => {
    const cookie = await openGuestCart(app);
    const keep = await makeProduct("keep", 30_000);
    const drop = await makeProduct("drop", 40_000);
    await addLine(app, cookie, keep.id);
    await addLine(app, cookie, drop.id);

    const res = await remove(cookie, drop.id);
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines.map((l) => l.productId)).toEqual([keep.id]);
    // The total followed the removal rather than being remembered.
    expect(body(res).cart.money.subtotalMinor).toBe(30_000);
    await expectGone("cartLine", { productEntryId: drop.id });
    await expectPersisted("cartLine", { productEntryId: keep.id });
  });

  it("S3 — the cart survives being emptied; it is never auto-deleted", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("last", 10_000);
    await addLine(app, cookie, product.id);
    const { cart } = body(await remove(cookie, product.id));

    // The same cookie must still find the same cart afterwards, or the customer
    // silently gets a new basket on the next page load.
    expect(body(await readCart(app, cookie)).cart.id).toBe(cart.id);
    await expectPersisted("cart", { id: cart.id });
  });

  it("S4 — removing a piece the basket never held is a 200, not a 404", async () => {
    const cookie = await openGuestCart(app);
    const held = await makeProduct("held", 10_000);
    const never = await makeProduct("never", 20_000);
    await addLine(app, cookie, held.id);

    const res = await remove(cookie, never.id);
    // Idempotent by design: a double-tapped remove must not raise an error.
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines.map((l) => l.productId)).toEqual([held.id]);
  });

  it("S5 — removing the same piece twice is idempotent", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("twice", 10_000);
    await addLine(app, cookie, product.id);

    expect((await remove(cookie, product.id)).statusCode).toBe(200);
    const second = await remove(cookie, product.id);
    expect(second.statusCode).toBe(200);
    expect(body(second).cart.lines).toEqual([]);
    expect(await prisma.cartLine.count()).toBe(0);
  });

  it("🔴 S6 — one basket's remove cannot reach another basket's line", async () => {
    const mine = await openGuestCart(app);
    const theirs = await openGuestCart(app);
    const shared = await makeProduct("wanted-by-both", 50_000);
    // Adding does not reserve, so both baskets may legitimately hold the piece.
    await addLine(app, mine, shared.id);
    await addLine(app, theirs, shared.id);
    expect(await prisma.cartLine.count({ where: { productEntryId: shared.id } })).toBe(2);

    await remove(mine, shared.id);

    // 🔴 The delete is scoped by cart id. Scoped by product alone it would empty
    // the neighbour's basket too, and both customers would see a 200.
    expect(body(await readCart(app, mine)).cart.lines).toEqual([]);
    expect(body(await readCart(app, theirs)).cart.lines.map((l) => l.productId)).toEqual([
      shared.id,
    ]);
    expect(await prisma.cartLine.count({ where: { productEntryId: shared.id } })).toBe(1);
  });

  it("🔴 S7 — with the cart feature off, the remove denies the endpoint exists", async () => {
    const cookie = await openGuestCart(app);
    const product = await makeProduct("gated", 10_000);
    await addLine(app, cookie, product.id);
    await setFeature("cart", false);
    expectError(await remove(cookie, product.id), 404);
    // The line is still there — a 404 from the gate must not have removed it.
    await expectPersisted("cartLine", { productEntryId: product.id });
  });
});
