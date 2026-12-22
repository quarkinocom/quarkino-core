import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  addCartLine,
  createGuestCart,
  findCartByToken,
} from "../../src/repositories/cart/cart.repository.js";
import { createCoupon } from "../../src/repositories/coupon/coupon.repository.js";
import {
  applyCouponToCart,
  removeCouponFromCart,
} from "../../src/services/coupon/coupon-cart.service.js";
import { buildCartView } from "../../src/services/cart/cart.service.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T5.6 — applying/removing a coupon on a cart, re-validated on read.
// M29 T29.12 made coupons plural; the shape below follows, the behaviour does not.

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

async function makeProduct(slug: string, priceCents: number, brandId?: string) {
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
      data: {
        price_cents: priceCents,
        availability: "in_stock",
        ...(brandId ? { brand: brandId } : {}),
      },
    },
  });
}

const rules = (r: unknown[]) =>
  r as import("../../src/generated/prisma/client.js").Prisma.InputJsonValue;

describe("coupon on cart (T5.6)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("applies an eligible PERCENTAGE code — discount backed out of the total", async () => {
    await seedItalianVat();
    const cart = await createGuestCart("c1", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("house", 120000);
    await addCartLine(cart.id, p.id, 120000);
    await createCoupon({
      organizationId: "org_root",
      code: "TEN",
      rules: rules([{ type: "PERCENTAGE", config: { percent: 10 } }]),
    });

    const reloaded = await findCartByToken("c1", ROOT_ORGANIZATION_ID);
    await applyCouponToCart(reloaded!, "ten"); // case-insensitive

    const view = await buildCartView((await findCartByToken("c1", ROOT_ORGANIZATION_ID))!);
    expect(view.coupons).toMatchObject([{ code: "TEN", discountMinor: 12000 }]);
    expect(view.money).toMatchObject({
      subtotalMinor: 120000,
      discountMinor: 12000,
      totalMinor: 108000,
      netMinor: 88525, // round(108000 / 1.22)
    });
    expect(view.money.tax?.totalMinor).toBe(19475);
  });

  it("rejects an ineligible code with 422 and attaches nothing", async () => {
    const cart = await createGuestCart("c2", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("bag", 100000);
    await addCartLine(cart.id, p.id, 100000);
    await createCoupon({
      organizationId: "org_root",
      code: "BIG",
      rules: rules([{ type: "MIN_TOTAL", config: { cents: 500000 } }]),
    });

    await expect(
      applyCouponToCart((await findCartByToken("c2", ROOT_ORGANIZATION_ID))!, "BIG"),
    ).rejects.toMatchObject({
      statusCode: 422,
    });
    expect((await findCartByToken("c2", ROOT_ORGANIZATION_ID))?.coupons).toEqual([]);
  });

  it("🔴 F-635: a refusal's amount is written in the cart's currency, not in euro", async () => {
    await prisma.currency.create({
      data: { code: "JPY", name: "Yen", symbol: "¥", minorUnit: 0, isDefault: true },
    });
    await bustCurrencyCache();
    const cart = await createGuestCart("c-yen", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("yen-bag", 1000);
    await addCartLine(cart.id, p.id, 1000);
    await createCoupon({
      organizationId: "org_root",
      code: "YEN",
      rules: rules([{ type: "MIN_TOTAL", config: { cents: 500000 } }]),
    });
    const error = await applyCouponToCart(
      (await findCartByToken("c-yen", ROOT_ORGANIZATION_ID))!,
      "YEN",
    ).catch((e: unknown) => e);
    expect((error as { messageParams?: Record<string, unknown> }).messageParams).toEqual({
      amount: "¥500,000",
    });
  });

  it("rejects an unknown code with 422", async () => {
    const cart = await createGuestCart("c3", ROOT_ORGANIZATION_ID);
    await expect(applyCouponToCart(cart, "NOPE")).rejects.toMatchObject({ statusCode: 422 });
  });

  it("removing the coupon restores the full total", async () => {
    const cart = await createGuestCart("c4", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("ring", 200000);
    await addCartLine(cart.id, p.id, 200000);
    await createCoupon({
      organizationId: "org_root",
      code: "FIVE",
      rules: rules([{ type: "PERCENTAGE", config: { percent: 5 } }]),
    });
    await applyCouponToCart((await findCartByToken("c4", ROOT_ORGANIZATION_ID))!, "FIVE");

    await removeCouponFromCart((await findCartByToken("c4", ROOT_ORGANIZATION_ID))!);
    const view = await buildCartView((await findCartByToken("c4", ROOT_ORGANIZATION_ID))!);
    expect(view.coupons).toEqual([]);
    expect(view.money.totalMinor).toBe(200000);
  });

  it("drops a coupon that became ineligible between apply and read", async () => {
    const cart = await createGuestCart("c5", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("cuff", 100000);
    await addCartLine(cart.id, p.id, 100000);
    const coupon = await createCoupon({
      organizationId: "org_root",
      code: "ONOFF",
      rules: rules([{ type: "PERCENTAGE", config: { percent: 10 } }]),
    });
    await applyCouponToCart((await findCartByToken("c5", ROOT_ORGANIZATION_ID))!, "ONOFF");

    // Admin deactivates it after it was applied.
    await prisma.coupon.update({ where: { id: coupon.id }, data: { isActive: false } });

    const view = await buildCartView((await findCartByToken("c5", ROOT_ORGANIZATION_ID))!);
    expect(view.coupons).toEqual([]);
    expect(view.couponsDropped).toMatchObject([{ code: "ONOFF", reasonKey: "coupon.not_active" }]);
    expect(view.money.totalMinor).toBe(100000); // full price restored
    expect((await findCartByToken("c5", ROOT_ORGANIZATION_ID))?.coupons).toEqual([]); // detached in the DB
  });

  it("SCOPE limits the discount to the matching brand", async () => {
    const cart = await createGuestCart("c6", ROOT_ORGANIZATION_ID);
    const house = await makeProduct("v", 100000, "brand-house");
    const second = await makeProduct("b", 200000, "brand-second");
    await addCartLine(cart.id, house.id, 100000);
    await addCartLine(cart.id, second.id, 200000);
    await createCoupon({
      organizationId: "org_root",
      code: "HOUSE50",
      rules: rules([
        { type: "SCOPE", config: { includeBrands: ["brand-house"] } },
        { type: "PERCENTAGE", config: { percent: 50 } },
      ]),
    });

    await applyCouponToCart((await findCartByToken("c6", ROOT_ORGANIZATION_ID))!, "HOUSE50");
    const view = await buildCartView((await findCartByToken("c6", ROOT_ORGANIZATION_ID))!);
    // 50% of only the house line (100000) = 50000.
    expect(view.money.discountMinor).toBe(50000);
    expect(view.money.subtotalMinor).toBe(300000);
  });
});
