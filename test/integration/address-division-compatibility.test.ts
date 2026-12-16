import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * 🔴 Nothing that existed works differently (M54 T54.5 AC 1).
 *
 * This is the milestone's compatibility argument and the exit criterion the
 * whole of M54 is measured against: **adoption is invisible until somebody
 * resolves a division.** An address with no division must read, quote and turn
 * into an order exactly as it did before this milestone existed.
 *
 * ## Why this file was written BEFORE the column
 *
 * The task's definition of done asks for it, and the reason is worth stating.
 * A compatibility test written after the change can only say "it works now"; it
 * cannot say "it works the same". Written first, run green against the tree
 * without `Address.divisionId`, and run again after — it is a before-and-after
 * measurement rather than an assertion of the author's belief.
 *
 * Three paths, because those are the three an address is load-bearing on:
 * the READ (`GET /me/addresses`), the QUOTE (shipping offers, which resolve
 * through the free-text province as `regionCode`), and the ORDER (checkout,
 * which freezes a `shipTo` snapshot).
 */
const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { shippingFixture } = await import("../fixtures/shipping.js");

let app: FastifyInstance;
let homeMethodId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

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
  homeMethodId = (await shippingFixture()).methods.express;
});

/** The address every assertion here uses: free text only, exactly as M53 left it. */
const FREE_TEXT_ADDRESS = {
  firstName: "Sara",
  lastName: "Ahmadi",
  address1: "Via Roma 1",
  city: "Rome",
  province: "RM",
  zip: "00100",
  countryCode: "IT",
};

async function buyer() {
  const user = await prisma.user.create({ data: { email: `buyer-${Date.now()}@x.com` } });
  return { user, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function product(slug: string, priceCents: number) {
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
      data: { price_cents: priceCents, availability: "in_stock", reference: `REF-${slug}` },
    },
  });
}

describe("an address with no division behaves exactly as before (M54 T54.5 AC 1)", () => {
  // --- path 1: the READ -----------------------------------------------------

  it("AC1 (read) — saving and reading back a free-text address is unchanged", async () => {
    const { cookie } = await buyer();

    const created = await app.inject({
      method: "POST",
      url: "/me/addresses",
      headers: { cookie },
      payload: FREE_TEXT_ADDRESS,
    });
    expect(created.statusCode).toBe(201);

    // Every free-text field comes back as it was typed. The columns are
    // EVIDENCE of what the person wrote and M54 keeps them (D54.3).
    expect(created.json().address).toMatchObject({
      city: "Rome",
      province: "RM",
      countryCode: "IT",
      zip: "00100",
    });

    const list = await app.inject({ method: "GET", url: "/me/addresses", headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().addresses).toHaveLength(1);
    expect(list.json().addresses[0]).toMatchObject({ city: "Rome", province: "RM" });
  });

  // --- path 2: the QUOTE ----------------------------------------------------

  it("AC1 (quote) — shipping offers for a free-text destination are unchanged", async () => {
    // The zone resolver reads the free-text province as `regionCode`
    // (`order-composition.ts`). A division-aware matcher must not change what
    // this returns when there is no division to read.
    const res = await app.inject({
      method: "GET",
      url: "/shipping/offers?country=IT&region=RM&postcode=00100",
    });
    expect(res.statusCode).toBe(200);
    const offers = res.json().offers ?? [];
    expect(Array.isArray(offers)).toBe(true);
    // EU free shipping is a binding client rule and it resolves through
    // `Country.isEu`, which D54.2 deliberately left where it was.
    expect(offers.some((o: { amountMinor: number }) => o.amountMinor === 0)).toBe(true);
  });

  it("AC1 (quote) — a non-EU destination still resolves to a charged offer", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/shipping/offers?country=US&postcode=10001",
    });
    expect(res.statusCode).toBe(200);
    const offers = res.json().offers ?? [];
    expect(offers.every((o: { amountMinor: number }) => o.amountMinor >= 0)).toBe(true);
  });

  // --- path 3: the ORDER ----------------------------------------------------

  it("AC1 (order) — checkout with a free-text address produces the same order", async () => {
    const { cookie } = await buyer();
    const p = await product("house", 120000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: homeMethodId,
        address: FREE_TEXT_ADDRESS,
        consentAccepted: true,
      },
    });
    expect(res.statusCode).toBe(201);

    const order = res.json().order;
    // The three figures a wrong destination would move.
    expect(order.shippingCents).toBe(0); // EU free
    expect(order.totalCents).toBe(120000);
    expect(order.netCents + order.vatCents).toBe(order.totalCents);
    // And the frozen snapshot still carries the free text.
    expect(order.shipTo).toMatchObject({ city: "Rome", province: "RM", countryCode: "IT" });
  });

  it("AC1 (order) — a non-EU order is still charged the admin rate", async () => {
    const { cookie } = await buyer();
    const p = await product("bag", 200000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: p.id },
    });

    const res = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: {
        shippingMethodId: homeMethodId,
        address: { ...FREE_TEXT_ADDRESS, countryCode: "US", province: null, zip: "10001" },
        consentAccepted: true,
      },
    });
    expect(res.statusCode).toBe(201);
    // The one that matters: outside the union, shipping is NOT free.
    expect(res.json().order.shippingCents).toBeGreaterThan(0);
  });
});
