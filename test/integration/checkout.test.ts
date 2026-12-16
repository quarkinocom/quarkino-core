import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");

// T6.4 — checkout: guest gate, shipping money, consent, availability, snapshot.

describe("checkout (T6.4)", () => {
  let app: FastifyInstance;
  let homeMethodId: string;
  let pickupMethodId: string;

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
    await prisma.country.createMany({
      data: [
        { code: "IT", name: "Italy", isEu: true },
        { code: "US", name: "United States", isEu: false },
      ],
    });
    const { methods } = await shippingFixture();
    homeMethodId = methods.express;
    pickupMethodId = methods.pickup;
  });

  async function makeProduct(slug: string, priceCents: number, availability = "in_stock") {
    const type = await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: { price_cents: priceCents, availability, reference: `REF-${slug}` },
      },
    });
  }

  const cartCookie = (res: Awaited<ReturnType<FastifyInstance["inject"]>>): string => {
    const c = res.cookies.find((x) => x.name === "cart_token");
    return c ? `cart_token=${c.value}` : "";
  };

  async function guestCartWith(productId: string): Promise<string> {
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cartCookie(start);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId },
    });
    return cookie;
  }

  const address = { address1: "Via Roma 1", city: "Rome", zip: "00100", countryCode: "IT" };

  async function setSetting(key: string, value: boolean) {
    await prisma.setting.create({
      data: { key, group: "commerce", label: key, type: "BOOLEAN", value },
    });
  }

  it("refuses guest checkout by default (403), allows it when enabled", async () => {
    const p = await makeProduct("bag", 120000);
    const cookie = await guestCartWith(p.id);

    const denied = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: homeMethodId, address, email: "g@x.com", consentAccepted: true },
    });
    expect(denied.statusCode).toBe(403);

    await setSetting("checkout_guest_enabled", true);
    const ok = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: homeMethodId, address, email: "g@x.com", consentAccepted: true },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().order.email).toBe("g@x.com");
    expect(ok.json().order.status).toBe("pending_payment");
  });

  it("computes free EU shipping and a VAT-inclusive total", async () => {
    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const p = await makeProduct("house", 120000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: true },
    });
    expect(res.statusCode).toBe(201);
    const order = res.json().order;
    expect(order.shippingCents).toBe(0); // EU free
    expect(order.totalCents).toBe(120000);
    expect(order.netCents + order.vatCents).toBe(order.totalCents);
    expect(order.lines[0]).toMatchObject({ reference: "REF-house", unitPriceCents: 120000 });
    expect(order.shipTo).toMatchObject({ city: "Rome" });
    // The piece is now held.
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("charges the admin rate for a non-EU destination", async () => {
    const user = await prisma.user.create({ data: { email: "us@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const p = await makeProduct("bag", 200000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: {
        shippingMethodId: homeMethodId,
        address: { ...address, city: "New York", zip: "10001", countryCode: "US" },
        consentAccepted: true,
      },
    });
    const order = res.json().order;
    expect(order.shippingCents).toBe(6000); // Express to RoW
    expect(order.totalCents).toBe(206000);
  });

  it("requires consent and (for home delivery) an address", async () => {
    const user = await prisma.user.create({ data: { email: "a@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const p = await makeProduct("ring", 100000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: p.id },
    });

    const noConsent = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: false },
    });
    expect(noConsent.statusCode).toBe(400);

    const noAddress = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: homeMethodId, consentAccepted: true },
    });
    expect(noAddress.statusCode).toBe(400);
  });

  it("allows Private Pickup with no address and free shipping", async () => {
    const user = await prisma.user.create({ data: { email: "p@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const p = await makeProduct("cuff", 90000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().order.deliveryType).toBe("PRIVATE_PICKUP");
    expect(res.json().order.shippingCents).toBe(0);
    expect(res.json().order.shipTo).toBeNull();
  });

  it("rejects checkout of a piece already held by another cart (409)", async () => {
    const user = await prisma.user.create({ data: { email: "late@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const p = await makeProduct("scarce", 500000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie: auth },
      payload: { productId: p.id },
    });

    // Someone else reserves it first.
    const otherCart = await prisma.cart.create({ data: { token: "other" } });
    const { reserveProduct } =
      await import("../../src/repositories/cart/reservation.repository.js");
    await reserveProduct(p.id, otherCart.id, new Date(Date.now() + 3600_000));

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: homeMethodId, address, consentAccepted: true },
    });
    expect(res.statusCode).toBe(409);
  });

  it("rejects an empty cart with 400", async () => {
    const user = await prisma.user.create({ data: { email: "empty@x.com" } });
    const auth = `access_token=${app.jwt.sign({ userId: user.id })}`;
    await app.inject({ method: "GET", url: "/cart", headers: { cookie: auth } }); // creates empty cart

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie: auth },
      payload: { shippingMethodId: pickupMethodId, consentAccepted: true },
    });
    expect(res.statusCode).toBe(400);
  });
});
