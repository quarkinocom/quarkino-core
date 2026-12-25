import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  createGuestCart,
  createUserCart,
  findCartById,
  findCartByToken,
  findCartByUserId,
  addCartLine,
  mergeGuestIntoUser,
} from "../../src/repositories/cart/cart.repository.js";
import { reserveProduct } from "../../src/repositories/cart/reservation.repository.js";
import { bustCurrencyCache } from "../../src/services/currency/currency.service.js";
import {
  addLineToCart,
  buildCartView,
  mergeCartsOnLogin,
  removeLineFromCart,
  setCartGift,
} from "../../src/services/cart/cart.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { composeFirstParty } from "../helpers/composition.js";

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// T5.3 — cart orchestration: availability guards, money, gift, merge.
// M29 T29.12: the 22% is no longer a constant in the code, so a test that wants
// today's numbers has to configure the rate that produces them.

async function seedItalianVat() {
  // The currency registry is cached across files; seed then bust, or a run
  // ordered after a currency-free file reads a stale empty registry.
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
      data: { price_cents: priceCents, availability },
    },
  });
}

describe("cart service (T5.3)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("adds an in-stock piece with a price snapshot and computes tax-inclusive money", async () => {
    await seedItalianVat();
    const cart = await createGuestCart("t1", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("house", 120000);

    const after = await addLineToCart(cart, p.id);
    expect(after.lines).toHaveLength(1);
    expect(after.lines[0]?.unitPriceCents).toBe(120000);

    const view = await buildCartView(after);
    expect(view.money).toMatchObject({
      subtotalMinor: 120000,
      totalMinor: 120000,
      netMinor: 98361,
    });
    expect(view.money.tax).toMatchObject({ totalMinor: 21639 });
    expect(view.money.currency).toMatchObject({ code: "EUR", minorUnit: 2 });
  });

  it("charges nothing at all when no tax is configured — and says so with a null block", async () => {
    const cart = await createGuestCart("t1b", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("untaxed", 120000);
    const view = await buildCartView(await addLineToCart(cart, p.id));
    expect(view.money.tax).toBeNull();
    expect(view.money).toMatchObject({ totalMinor: 120000, netMinor: 120000 });
  });

  it("rejects adding a non-in_stock piece (409) and a duplicate (409)", async () => {
    const cart = await createGuestCart("t2", ROOT_ORGANIZATION_ID);
    const sold = await makeProduct("sold-piece", 50000, "sold");
    await expect(addLineToCart(cart, sold.id)).rejects.toMatchObject({ statusCode: 409 });

    const p = await makeProduct("ok", 50000);
    const withOne = await addLineToCart(cart, p.id);
    await expect(addLineToCart(withOne, p.id)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("returns 404 for an unknown or unpublished product", async () => {
    const cart = await createGuestCart("t3", ROOT_ORGANIZATION_ID);
    await expect(addLineToCart(cart, "nope")).rejects.toMatchObject({ statusCode: 404 });

    const draft = await prisma.entry.create({
      data: {
        contentTypeId: (await makeProduct("seed", 1)).contentTypeId,
        title: "draft",
        slug: "draft-x",
        status: "DRAFT",
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
    await expect(addLineToCart(cart, draft.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("toggles gift packaging and reflects it in the money block; removing the last line keeps an empty cart", async () => {
    const cart = await createGuestCart("t4", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("bag", 240000);
    let c = await addLineToCart(cart, p.id);

    c = await setCartGift(c, true);
    expect((await buildCartView(c)).money.giftPackaging).toBe(true);

    c = await removeLineFromCart(c, p.id);
    expect(c.lines).toHaveLength(0);
    expect(await findCartByToken("t4", ROOT_ORGANIZATION_ID)).not.toBeNull(); // cart still exists, just empty
    expect((await buildCartView(c)).money.totalMinor).toBe(0);
  });

  it("prunes a sold/removed line on read and reports it", async () => {
    const cart = await createGuestCart("t5", ROOT_ORGANIZATION_ID);
    const p1 = await makeProduct("keep", 100000);
    const p2 = await makeProduct("will-sell", 200000);
    await addCartLine(cart.id, p1.id, 100000);
    await addCartLine(cart.id, p2.id, 200000);

    // p2 sells out from under the cart.
    await prisma.entry.update({
      where: { id: p2.id },
      data: { data: { price_cents: 200000, availability: "sold" } },
    });

    const loaded = await findCartByToken("t5", ROOT_ORGANIZATION_ID);
    const view = await buildCartView(loaded!);
    expect(view.lines.map((l) => l.productId)).toEqual([p1.id]);
    expect(view.removed).toEqual([{ productEntryId: p2.id, reason: "sold" }]);
    expect(view.money.subtotalMinor).toBe(100000);
    // The stale line was pruned from the DB.
    expect((await findCartByToken("t5", ROOT_ORGANIZATION_ID))?.lines).toHaveLength(1);
  });

  it("merges a guest cart into the user's on login and carries an active hold", async () => {
    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    const guest = await createGuestCart("g1", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("reserved-piece", 300000);
    await addCartLine(guest.id, p.id, 300000);
    await reserveProduct(p.id, guest.id, new Date(Date.now() + 3600_000));

    const merged = await mergeCartsOnLogin("g1", user.id, ROOT_ORGANIZATION_ID);
    expect(merged.userId).toBe(user.id);
    expect(merged.lines).toHaveLength(1);

    // The hold followed the cart.
    const hold = await prisma.reservation.findFirst({
      where: { productEntryId: p.id, status: "ACTIVE" },
    });
    expect(hold?.cartId).toBe(merged.id);
    expect(await findCartByToken("g1", ROOT_ORGANIZATION_ID)).toBeNull();
  });
});

// A cart is read through every loader the repository has, and through a
// caller's own read that includes only lines and codes. Each must build its
// view with no packaging chosen and no option defined, and a caller's read
// still gets the option the basket chose.
describe("the cart view, from every way a cart is loaded", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const unwrapped = {
    giftPackaging: false,
    giftPackagingOptions: [],
    giftPackagingOption: null,
    giftPackagingDropped: null,
  };

  it("builds the view from each loader, with no packaging chosen and no option defined", async () => {
    await seedItalianVat();
    const user = await prisma.user.create({ data: { email: "loader@x.com" } });
    const other = await prisma.user.create({ data: { email: "merger@x.com" } });
    const p = await makeProduct("loaded-piece", 1000);
    const guest = await createGuestCart("loader-guest", ROOT_ORGANIZATION_ID);
    await addCartLine(guest.id, p.id, 1000);
    const own = await createUserCart(user.id, ROOT_ORGANIZATION_ID);
    await createGuestCart("loader-merge", ROOT_ORGANIZATION_ID);

    const loaded = {
      createGuestCart: guest,
      createUserCart: own,
      findCartByToken: await findCartByToken("loader-guest", ROOT_ORGANIZATION_ID),
      findCartByUserId: await findCartByUserId(user.id, ROOT_ORGANIZATION_ID),
      findCartById: await findCartById(guest.id),
      mergeGuestIntoUser: await mergeGuestIntoUser("loader-merge", other.id, ROOT_ORGANIZATION_ID),
      "a caller's own read, lines and codes only": await prisma.cart.findUniqueOrThrow({
        where: { id: guest.id },
        include: { lines: true, coupons: true },
      }),
    };
    for (const [loader, cart] of Object.entries(loaded)) {
      expect(cart, loader).not.toBeNull();
      const view = await buildCartView(cart!);
      expect(view, loader).toMatchObject(unwrapped);
    }
  });

  it("a caller's own read still gets the option the basket chose", async () => {
    await seedItalianVat();
    const p = await makeProduct("chosen-piece", 1000);
    const cart = await createGuestCart("loader-chosen", ROOT_ORGANIZATION_ID);
    await addCartLine(cart.id, p.id, 1000);
    // Two options, so the default (the lowest) is not the one chosen.
    for (const [key, position, amountMinor] of [
      ["ribbon", 0, 200],
      ["box", 1, 450],
    ] as const) {
      await prisma.giftPackagingOption.create({
        data: {
          key,
          name: key,
          position,
          prices: { create: { currencyCode: "EUR", amountMinor } },
        },
      });
    }
    await setCartGift(cart, { giftPackagingKey: "box" });

    const bare = await prisma.cart.findUniqueOrThrow({
      where: { id: cart.id },
      include: { lines: true, coupons: true },
    });
    const view = await buildCartView(bare);
    expect(view.giftPackaging).toBe(true);
    expect(view.giftPackagingOption).toEqual({ key: "box", name: "box", priceMinor: 450 });
  });
});
