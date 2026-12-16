import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectNoPii } from "../../helpers/contract.js";
import type { CartBody } from "./_fixtures.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const {
  seedShop,
  setVatPercent,
  setFeature,
  makeProduct,
  cartCookie,
  cartSetCookieHeader,
  openGuestCart,
  addLine,
  readCart,
} = await import("./_fixtures.js");

/**
 * The cart read (M30 T30.12, #581).
 *
 * ## The cookie IS the credential, and that is the whole security model
 *
 * A guest cart has no owner. `cart_token` is a
 * CSPRNG value in an HttpOnly cookie, and `findCartByToken` hands back whatever
 * cart carries it — so "user A cannot read user B's cart" is true here only
 * because B's token is unguessable, never because the server checks who is
 * asking. That makes the cookie's ATTRIBUTES load-bearing in a way they are not
 * on an authenticated route: HttpOnly is what stops a script reading the bag,
 * and it is the only thing that does.
 *
 * The `ownership` scenarios below therefore assert two different things, and
 * both matter: that a token reaches exactly one cart (S8), and that a token
 * which names nothing does not reach a random one (S7).
 *
 * ## Why an unknown token opens a NEW cart instead of 404ing
 *
 * `resolveCartForRequest` treats an unrecognised `cart_token` as no token at
 * all. That is deliberate and it is the right answer for a shop: a cart the
 * expiry job swept, or a cookie carried over from another environment, must not
 * leave a customer looking at an error page they cannot clear. It is recorded
 * here because it makes `notfound` non-applicable on this endpoint, and an
 * absent class reads as an oversight unless something says otherwise.
 *
 * ## Totals are recomputed, never remembered
 *
 * There is no materialised total column on `carts`. `buildCartView` re-resolves
 * prices, re-validates every code and recomputes the money on EVERY read, which
 * is what S5 proves by moving a price behind the cart's back. The same pass is
 * also self-healing: it prunes sold lines and follows a moved price, so the two
 * assertions in S5 are one mechanism seen twice.
 */
describe("GET /cart/ — the guest and member cart read", () => {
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
  });

  const body = (res: { json: () => unknown }) => res.json() as CartBody;

  it("S1 — a first visit mints a cart and an empty basket costs nothing", async () => {
    await seedShop();
    const res = await app.inject({ method: "GET", url: "/cart" });

    expect(res.statusCode).toBe(200);
    const { cart } = body(res);
    expect(cart.lines).toEqual([]);
    expect(cart.money.subtotalMinor).toBe(0);
    expect(cart.money.totalMinor).toBe(0);
    // An empty basket still states its currency — a storefront renders "€0,00"
    // rather than having to guess which zero it is looking at.
    expect(cart.money.currency.code).toBe("EUR");

    // Round-trip: the cart the response describes is a row that exists.
    const row = await prisma.cart.findUnique({ where: { id: cart.id } });
    expect(row?.token, "the minted cart is keyed by the token it just issued").toBeTruthy();
  });

  it("S2 — a second, different input: the same cart carrying a priced line", async () => {
    await seedShop();
    const cookie = await openGuestCart(app);
    const product = await makeProduct("house", 120_000);
    await addLine(app, cookie, product.id);

    const { cart } = body(await readCart(app, cookie));
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]).toMatchObject({ productId: product.id, unitPriceMinor: 120_000 });
    // 22% VAT inclusive of the shelf price: net = 120000 / 1.22.
    expect(cart.money).toMatchObject({ subtotalMinor: 120_000, totalMinor: 120_000 });
    expect(cart.money.tax?.breakdown).toEqual([
      { key: "vat", label: "VAT", percent: 22, amountMinor: 21_639 },
    ]);
  });

  it("S3 — the cart cookie is HttpOnly, Path=/ and SameSite-constrained", async () => {
    await seedShop();
    const res = await app.inject({ method: "GET", url: "/cart" });
    const header = cartSetCookieHeader(res);

    expect(header, "no cart_token cookie was issued at all").not.toBe("");
    // 🔴 HttpOnly is the only thing standing between a script on the storefront
    // and the bearer token for the whole basket. There is no server-side owner
    // check to fall back on.
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/Path=\//i);
    expect(header).toMatch(/SameSite=(Lax|Strict|None)/i);
    // Non-production runs over http, so Secure is config-driven and correctly
    // absent here; asserting it would pin the test to the deployment, not the code.
  });

  it("S4 — a cart is private and must never be cached, not even by a shared cache", async () => {
    await seedShop();
    const res = await app.inject({ method: "GET", url: "/cart" });
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.headers["cache-control"]).toContain("private");
  });

  it("🔴 S5 — a price moved behind the cart's back changes the total on the next read", async () => {
    await seedShop();
    const cookie = await openGuestCart(app);
    const product = await makeProduct("repriced", 100_000);
    await addLine(app, cookie, product.id);
    expect(body(await readCart(app, cookie)).cart.money.subtotalMinor).toBe(100_000);

    // The shelf price moves. Nothing tells the cart.
    await prisma.entry.update({
      where: { id: product.id },
      data: { data: { price_cents: 150_000, availability: "in_stock" } },
    });

    const { cart } = body(await readCart(app, cookie));
    expect(cart.money.subtotalMinor, "the total was served from a stale figure").toBe(150_000);
    expect(cart.repriced).toEqual([
      { productEntryId: product.id, fromMinor: 100_000, toMinor: 150_000 },
    ]);
    // Round-trip: the read FOLLOWED the price rather than merely reporting it,
    // or the same change would be announced again for ever.
    const line = await prisma.cartLine.findFirst({ where: { productEntryId: product.id } });
    expect(line?.unitPriceCents).toBe(150_000);
  });

  it("🔴 S6 — VAT comes from the resolved tax rules, not from a literal", async () => {
    await seedShop();
    const cookie = await openGuestCart(app);
    const product = await makeProduct("taxed", 100_000);
    await addLine(app, cookie, product.id);

    const at22 = body(await readCart(app, cookie)).cart.money;
    expect(at22.tax?.breakdown).toEqual([
      { key: "vat", label: "VAT", percent: 22, amountMinor: 18_033 },
    ]);

    // Same basket, same price, a different rule.
    await setVatPercent(10, "IVA");
    const at10 = body(await readCart(app, cookie)).cart.money;
    expect(at10.tax?.breakdown).toEqual([
      { key: "vat", label: "IVA", percent: 10, amountMinor: 9_091 },
    ]);
    expect(at10.netMinor, "the net moved with the rate").not.toBe(at22.netMinor);
  });

  it("S7 — an unrecognised cart_token opens a fresh cart rather than failing", async () => {
    await seedShop();
    const res = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { cookie: "cart_token=nothing-ever-had-this-value" },
    });

    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines).toEqual([]);
    // A NEW token is issued — the caller is not left holding a dead one.
    const issued = cartCookie(res);
    expect(issued).not.toContain("nothing-ever-had-this-value");
    expect(issued).toContain("cart_token=");
  });

  it("🔴 S8 — one token reaches exactly one cart, and never the neighbour's", async () => {
    await seedShop();
    const mine = await openGuestCart(app);
    const theirs = await openGuestCart(app);
    const a = await makeProduct("mine", 10_000);
    const b = await makeProduct("theirs", 20_000);
    await addLine(app, mine, a.id);
    await addLine(app, theirs, b.id);

    const cartA = body(await readCart(app, mine)).cart;
    const cartB = body(await readCart(app, theirs)).cart;

    expect(cartA.id).not.toBe(cartB.id);
    expect(cartA.lines.map((l) => l.productId)).toEqual([a.id]);
    expect(cartB.lines.map((l) => l.productId)).toEqual([b.id]);
    // Two rows, two tokens — not one cart handed to both.
    expect(await prisma.cart.count()).toBe(2);
  });

  it("S9 — a stale or forged access_token degrades to a guest instead of 401ing", async () => {
    await seedShop();
    // A storefront carrying a expired login cookie must still be able to shop.
    // A 401 here would break the shop for everyone whose session lapsed.
    const res = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { cookie: "access_token=not.a.real.token" },
    });
    expect(res.statusCode).toBe(200);
    expect(body(res).cart.lines).toEqual([]);
  });

  it("S10 — a signed-in member reads their own cart, keyed by the account", async () => {
    await seedShop();
    const user = await prisma.user.create({ data: { email: "member@example.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const product = await makeProduct("member-piece", 80_000);

    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: product.id },
    });
    const { cart } = body(
      await app.inject({ method: "GET", url: "/cart", headers: { cookie: auth } }),
    );

    expect(cart.lines.map((l) => l.productId)).toEqual([product.id]);
    const row = await prisma.cart.findFirst({ where: { userId: user.id } });
    expect(row?.id, "a member's cart is keyed by the account, not by a cookie").toBe(cart.id);
    expect(row?.token, "a member cart carries no bearer token to leak").toBeNull();
  });

  it("🔴 S11 — nothing about how the shop is configured reaches the customer", async () => {
    await seedShop();
    const cookie = await openGuestCart(app);
    const product = await makeProduct("leaky", 100_000);
    await addLine(app, cookie, product.id);

    const res = await readCart(app, cookie);
    const wire = res.body;
    expectNoPii(res.json());
    // The tax BREAKDOWN tells a customer what they pay. The zone, the class and
    // the price list say how the shop is built, and are declared nowhere in the
    // response schema — see S12 for what is actually enforcing that.
    for (const internal of [
      "standard",
      "world",
      "zoneKey",
      "priceListId",
      "taxClass",
      "contexts",
    ]) {
      expect(wire, `"${internal}" leaked into the cart body`).not.toContain(internal);
    }
  });

  it("🔴 S12 — the response SCHEMA is the guard, not the mapper", async () => {
    await seedShop();
    const cookie = await openGuestCart(app);
    const product = await makeProduct("stripped", 100_000);
    await addLine(app, cookie, product.id);

    // `buildCartView` really does return `contexts` — the price and tax
    // contexts, which carry the price list id and the tax zone. It never
    // reaches the wire because Fastify strips what the schema does not declare.
    const { buildCartView } = await import("../../../src/services/cart/cart.service.js");
    const { findCartByToken } = await import("../../../src/repositories/cart/cart.repository.js");
    const token = cookie.replace("cart_token=", "");
    const row = await findCartByToken(token, ROOT_ORGANIZATION_ID);
    const view = await buildCartView(row!);
    expect(
      view.contexts,
      "the service stopped producing contexts — S11 now proves nothing",
    ).toBeDefined();

    // ...and the serialised body does not carry it.
    expect(Object.keys(body(await readCart(app, cookie)).cart)).not.toContain("contexts");
  });

  it("S14 — `requiresShipping` reaches the client, which is what it is for (#840)", async () => {
    // 🔴 The service has computed this since M29 and `cartSchema` never
    // declared it, so Fastify stripped it from every response: the one thing
    // its own comment says it exists for — letting checkout stop asking for an
    // address on an all-digital basket — was the thing it could not do.
    //
    // At the HTTP layer, deliberately. `digital-sales.test.ts` asserts the same
    // field by calling `buildCartView` as a SERVICE, which is below the layer
    // that strips, so it passed throughout and would pass again tomorrow. A
    // guard under the layer that breaks the thing cannot see it break.
    const cookie = await openGuestCart(app);
    const product = await makeProduct("needs-a-courier", 100_000);
    await addLine(app, cookie, product.id);

    const { cart } = body(await readCart(app, cookie));
    expect(cart.requiresShipping, "a physical basket has to be sent somewhere").toBe(true);

    // The client still cannot derive it, which is why the cart answers it: the
    // line deliberately does not publish its `kind`.
    expect(Object.keys(cart.lines[0] ?? {})).not.toContain("kind");
  });

  it("🔴 S13 — with the cart feature off the endpoint denies it exists", async () => {
    await seedShop();
    await setFeature("cart", false);
    const res = await app.inject({ method: "GET", url: "/cart" });
    // 404 and not 403: a disabled feature hides its existence (M23 D3).
    expectError(res, 404);
  });
});
