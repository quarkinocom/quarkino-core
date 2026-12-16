import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");

// T5.8 — the full M5 flow through the public API: guest adds two pieces, an
// admin coupon is applied, the cart is reserved, and the VAT-on-total money is
// asserted end to end.

describe("M5 full flow (T5.8)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await bustCurrencyCache();
  });

  /**
   * Since M29 T29.12 the 22% is configuration, not a constant in the code —
   * so the flow states the rate it expects to see backed out.
   */
  async function seedItalianVat() {
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "\u20ac", minorUnit: 2, isDefault: true },
    });
    const standard = await prisma.taxClass.create({
      data: { key: "standard", name: "Standard", isDefault: true },
    });
    const world = await prisma.taxZone.create({
      data: { key: "world", name: "Everywhere", isDefault: true },
    });
    await prisma.taxRate.create({
      data: {
        taxClassId: standard.id,
        taxZoneId: world.id,
        name: "IT 22%",
        components: [{ key: "vat", label: "VAT", percent: 22 }],
        validFrom: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await bustCurrencyCache();
  }

  async function makeProduct(slug: string, priceCents: number) {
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
        data: { price_cents: priceCents, availability: "in_stock" },
      },
    });
  }

  const cookieOf = (res: Awaited<ReturnType<FastifyInstance["inject"]>>) => {
    const c = res.cookies.find((x) => x.name === "cart_token");
    return c ? `cart_token=${c.value}` : "";
  };

  it("guest adds two pieces → applies a 10% code → reserves → money is tax-inclusive on the total", async () => {
    await seedItalianVat();
    const house = await makeProduct("house", 320000);
    const second = await makeProduct("second", 240000);

    // Admin creates a coupon (via the guarded API).
    const admin = await prisma.user.create({ data: { email: "admin@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    const adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    const created = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers: { cookie: adminCookie },
      payload: { code: "PRIVATE10", rules: [{ type: "PERCENTAGE", config: { percent: 10 } }] },
    });
    expect(created.statusCode).toBe(201);

    // Guest starts a cart and adds both pieces.
    const start = await app.inject({ method: "GET", url: "/cart" });
    const cookie = cookieOf(start);
    for (const id of [house.id, second.id]) {
      const r = await app.inject({
        method: "POST",
        url: "/cart/lines",
        headers: { cookie },
        payload: { productId: id },
      });
      expect(r.statusCode).toBe(201);
    }

    // Apply the code.
    const applied = await app.inject({
      method: "POST",
      url: "/cart/coupon",
      headers: { cookie },
      payload: { code: "private10" },
    });
    expect(applied.statusCode).toBe(200);

    // Reserve the whole cart.
    const reserved = await app.inject({
      method: "POST",
      url: "/cart/reserve",
      headers: { cookie },
    });
    expect(reserved.statusCode).toBe(200);

    // Final money: subtotal 560000, 10% off = 56000, total 504000, VAT backed
    // out of the total: net = round(504000 / 1.22) = 413115, vat = 90885.
    const view = (await app.inject({ method: "GET", url: "/cart", headers: { cookie } })).json()
      .cart;
    expect(view.coupons).toMatchObject([{ code: "PRIVATE10", discountMinor: 56000 }]);
    expect(view.money).toMatchObject({
      subtotalMinor: 560000,
      discountMinor: 56000,
      totalMinor: 504000,
      netMinor: 413115,
    });
    expect(view.money.currency).toMatchObject({ code: "EUR", minorUnit: 2 });
    expect(view.money.tax.totalMinor).toBe(90885);
    expect(view.money.netMinor + view.money.tax.totalMinor).toBe(view.money.totalMinor);

    // Both pieces are on hold and out of stock.
    expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(2);
    for (const id of [house.id, second.id]) {
      const row = await prisma.entry.findUnique({ where: { id } });
      expect((row?.data as { availability: string }).availability).toBe("reserved");
    }
  });
});
