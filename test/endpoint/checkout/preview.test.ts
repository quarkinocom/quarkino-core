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
const { seedShop, setSetting, guestCartWith, makeProduct, ADDRESS } =
  await import("./_fixtures.js");
const { setFeature } = await import("../cart/_fixtures.js");
const walletRepo = await import("../../../src/repositories/wallet/wallet.repository.js");
type Shop = Awaited<ReturnType<typeof seedShop>>;

/**
 * `POST /checkout/preview`: the order a checkout of the basket would place,
 * priced by the same composition and not placed. The figure it answers is the
 * one the order is then charged; nothing is held, written or superseded.
 */
describe("POST /checkout/preview — the order's money before it is placed", () => {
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
  const body = (over: Record<string, unknown> = {}) => ({
    shippingMethodId: shop.homeMethodId,
    address: ADDRESS,
    email: "guest@example.com",
    ...over,
  });

  it("S1 200 — 🔴 the preview's total is the total the order is then placed at, and it writes nothing", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    const before = {
      lines: await prisma.cartLine.count(),
      reservations: await prisma.reservation.count(),
    };

    const res = await post("/checkout/preview", cookie, body());
    expect(res.statusCode, res.body).toBe(200);
    const preview = res.json();
    expect(preview).toMatchObject({ currencyCode: "EUR", wallet: null });
    expect(preview.money.subtotalMinor).toBe(10_000);
    expect(preview.payableMinor).toBe(preview.money.totalMinor);
    expect(preview.expectedTotalMinor).toBe(preview.money.totalMinor);

    // Nothing placed, held or changed.
    expect(await prisma.order.count()).toBe(0);
    expect({
      lines: await prisma.cartLine.count(),
      reservations: await prisma.reservation.count(),
    }).toEqual(before);
    expect(res.headers["cache-control"]).toBe("private, no-store");

    // A figure of another moment is refused, in money and not in minor units.
    const moved = await post(
      "/checkout",
      cookie,
      body({ consentAccepted: true, expectedTotalMinor: preview.expectedTotalMinor + 100 }),
    );
    expect([moved.statusCode, moved.json().error.key]).toEqual([409, "checkout.price_changed"]);
    expect(moved.json().error.message).toMatch(/it is now €\d+\.\d\d instead of €\d+\.\d\d\./);

    // The order agrees with it, to the minor unit, and accepts its figure back.
    const placed = await post(
      "/checkout",
      cookie,
      body({ consentAccepted: true, expectedTotalMinor: preview.expectedTotalMinor }),
    );
    expect(placed.statusCode, placed.body).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.json().order.id } });
    expect({
      subtotalMinor: order.subtotalCents,
      // No wrapping chosen: nothing of the subtotal is packaging.
      giftPackagingMinor: 0,
      discountMinor: order.discountCents,
      shippingMinor: order.shippingCents,
      taxMinor: order.vatCents,
      totalMinor: order.totalCents,
    }).toEqual(preview.money);
  });

  it("S2 200 — an earlier unpaid order from the basket is left as it is", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    const first = await post("/checkout", cookie, body({ consentAccepted: true }));
    expect(first.statusCode, first.body).toBe(201);

    expect((await post("/checkout/preview", cookie, body())).statusCode).toBe(200);
    const earlier = await prisma.order.findUniqueOrThrow({ where: { id: first.json().order.id } });
    expect(earlier.cancelledAt).toBeNull();
    expect(await prisma.order.count()).toBe(1);
  });

  it("S3 400 / 403 — the order's own refusals: no courier for a basket that ships; a guest where the shop allows none", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    expectError(
      await post("/checkout/preview", cookie, body({ shippingMethodId: undefined })),
      400,
      "BAD_REQUEST",
    );
    await setSetting("checkout_guest_enabled", false);
    expectError(await post("/checkout/preview", cookie, body()), 403, "FORBIDDEN");
  });

  it("S4 400 — `consentAccepted` is not part of the preview's body", async () => {
    const { cookie } = await guestCartWith(app, "bag", 10_000);
    const res = await post("/checkout/preview", cookie, body({ consentAccepted: true }));
    expect(res.statusCode).toBe(400);
  });

  it("S5 200 — 🔴 with `useWallet`, what the balance covers and what it lacks; nothing is held", async () => {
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

    const res = await post(
      "/checkout/preview",
      cookie,
      body({ shippingMethodId: shop.pickupMethodId, address: undefined, useWallet: true }),
    );
    expect(res.statusCode, res.body).toBe(200);
    const preview = res.json();
    const total = preview.money.totalMinor;
    expect(preview.wallet).toEqual({ appliedMinor: 3_000, shortfallMinor: total - 3_000 });
    expect(preview.payableMinor).toBe(total - 3_000);
    expect(await prisma.walletHold.count()).toBe(0);

    // Without `useWallet`, the wallet is not asked.
    const plain = await post(
      "/checkout/preview",
      cookie,
      body({ shippingMethodId: shop.pickupMethodId, address: undefined }),
    );
    expect(plain.json()).toMatchObject({ wallet: null, payableMinor: total });
  });
});
