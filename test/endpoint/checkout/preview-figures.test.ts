import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, setSetting, guestCartWith, makeProduct } = await import("./_fixtures.js");
const { setFeature } = await import("../cart/_fixtures.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * The figures a storefront shows before the order, against the ones the order
 * is placed at: the total it confirms (`expectedTotalMinor`) and the courier's
 * price for a place picked from the division list.
 */
describe("POST /checkout/preview — the figures shown before an order is placed", () => {
  let app: FastifyInstance;
  let shop: Shop;
  let ip = 0;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    shop = await seedShop();
    await setSetting("checkout_guest_enabled", true);
  });

  const post = (url: string, cookie: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url,
      headers: { cookie },
      remoteAddress: `198.51.100.${++ip}`,
      payload,
    });

  it("S6 201 — 🔴 the total of a preview made with `useWallet` confirms an order sent without it, and with it", async () => {
    await setFeature("wallet", true);
    const user = await prisma.user.create({ data: { email: "buyer@example.com" } });
    const wallet = await walletRepo.ensureWallet({
      ownerUserId: user.id,
      currencyCode: "EUR",
      code: "main-eur",
      title: "Store credit",
      isDefault: true,
    });
    await walletRepo.appendEntry({
      walletId: wallet.id,
      direction: "CREDIT",
      amountMinor: 3_000,
      kind: "ADMIN_ADJUST",
      reason: "seed",
    });
    const cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
    const product = await makeProduct("bag", 10_000);
    await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    const body = { shippingMethodId: shop.pickupMethodId, email: "buyer@example.com" };

    const preview = await post("/checkout/preview", cookie, { ...body, useWallet: true });
    expect(preview.statusCode, preview.body).toBe(200);
    const { money, payableMinor } = preview.json() as {
      money: { totalMinor: number };
      payableMinor: number;
    };
    expect(payableMinor).toBe(money.totalMinor - 3_000);
    const place = (expectedTotalMinor: number, over: Record<string, unknown> = {}) =>
      post("/checkout", cookie, { ...body, consentAccepted: true, expectedTotalMinor, ...over });

    // What is left to pay is not the total: it is refused, with the wallet or without.
    expect(expectError(await place(payableMinor), 409).key).toBe("checkout.price_changed");
    expect(expectError(await place(payableMinor, { useWallet: true }), 409).key).toBe(
      "checkout.price_changed",
    );

    const plain = await place(money.totalMinor);
    expect(plain.statusCode, plain.body).toBe(201);
    expect(plain.json().order).toMatchObject({
      totalCents: money.totalMinor,
      walletAppliedCents: 0,
    });
    const paidPartly = await place(money.totalMinor, { useWallet: true });
    expect(paidPartly.statusCode, paidPartly.body).toBe(201);
    expect(paidPartly.json().order).toMatchObject({
      totalCents: money.totalMinor,
      walletAppliedCents: 3_000,
    });
    // What was stored: two orders at the previewed total, and none from the refusals.
    const stored = await prisma.order.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "asc" },
      select: { totalCents: true, walletAppliedCents: true },
    });
    expect(stored).toEqual([
      { totalCents: money.totalMinor, walletAppliedCents: 0 },
      { totalCents: money.totalMinor, walletAppliedCents: 3_000 },
    ]);
  });

  it("S7 200 — 🔴 a city named by `divisionId` is priced by the zone of the province above it, and the preview agrees", async () => {
    const node = (
      name: string,
      level: "COUNTRY" | "PROVINCE" | "CITY",
      path: string,
      depth: number,
    ) =>
      prisma.division.create({
        data: {
          name,
          level,
          path,
          depth,
          ...(depth === 0
            ? { countryCode: "IT" }
            : { parentId: path.split("/").filter(Boolean).at(-1)! }),
        },
      });
    const italy = await node("Italy", "COUNTRY", "/", 0);
    const lazio = await node("Lazio", "PROVINCE", `/${italy.id}/`, 1);
    const rome = await node("Rome", "CITY", `/${italy.id}/${lazio.id}/`, 2);
    const milan = await node("Milan", "CITY", `/${italy.id}/`, 1);
    const zone = await prisma.shippingZone.create({
      data: { name: "Lazio", countryCodes: [], divisionIds: [lazio.id], sortOrder: 9 },
    });
    await prisma.shippingRate.create({
      data: { methodId: shop.homeMethodId, zoneId: zone.id, amountMinor: 777 },
    });

    const { cookie } = await guestCartWith(app, "bag", 10_000);
    const quote = (query: string) =>
      app.inject({ method: "GET", url: `/cart/shipping-quote?${query}`, headers: { cookie } });
    const priceFor = async (query: string) => {
      const res = await quote(query);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { offers: { methodId: string; amountMinor: number }[] }).offers.find(
        (offer) => offer.methodId === shop.homeMethodId,
      )?.amountMinor;
    };

    expect(await priceFor(`country=IT&divisionId=${rome.id}`)).toBe(777);
    // The union's rate, which the fixture sets to 0, everywhere else.
    expect(await priceFor(`country=IT&divisionId=${milan.id}`)).toBe(0);
    expect(await priceFor("country=IT")).toBe(0);
    // A place alone does not say the country.
    expect((await quote(`divisionId=${rome.id}`)).statusCode).toBe(400);

    const preview = await post("/checkout/preview", cookie, {
      shippingMethodId: shop.homeMethodId,
      email: "guest@example.com",
      address: { address1: "Via Roma 1", zip: "00100", countryCode: "IT", divisionId: rome.id },
    });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().money.shippingMinor).toBe(777);
  });
});
