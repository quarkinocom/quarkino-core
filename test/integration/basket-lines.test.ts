import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  addCartLine,
  createGuestCart,
  createUserCart,
  mergeGuestIntoUser,
  takeOrderOutOfCart,
} from "../../src/repositories/cart/cart.repository.js";
import {
  releaseCartHolds,
  reserveProduct,
} from "../../src/repositories/cart/reservation.repository.js";
import { removeLineFromCart } from "../../src/services/cart/cart.service.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { quoteShipping } from "../../src/services/shipping/quote.js";

await composeFirstParty();

/** What a basket holds, keeps and gives up (#12). */
describe("basket lines, holds and codes (#12)", () => {
  beforeEach(async () => resetDatabase());

  const later = () => new Date(Date.now() + 60 * 60 * 1000);

  async function product(slug: string) {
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
        data: { price_cents: 1000, availability: "in_stock" },
      },
    });
  }
  const size = async (entry: { translationGroupId: string }, sku: string) =>
    (
      await prisma.productUnit.create({
        data: {
          translationGroupId: entry.translationGroupId,
          optionSignature: sku,
          isImplicit: false,
          organizationId: ROOT_ORGANIZATION_ID,
          unitOfMeasureId: (
            await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } })
          ).id,
        },
      })
    ).id;
  const cartOf = (id: string) =>
    prisma.cart.findUniqueOrThrow({ where: { id }, include: { lines: true, coupons: true } });
  const coupon = (code: string) =>
    prisma.coupon.create({ data: { code, rulebook: { create: { name: code } } } });

  describe("🔴 F-128: a line taken out gives its hold back", () => {
    it("so the piece is on the shelf again", async () => {
      const cart = await createGuestCart("t", ROOT_ORGANIZATION_ID);
      const bag = await product("bag");
      const line = await addCartLine(cart.id, bag.id, 1000);
      expect(await reserveProduct(bag.id, cart.id, later())).not.toBeNull();

      await removeLineFromCart(cart as never, bag.id);
      const unit = await prisma.productUnit.findUniqueOrThrow({
        where: { id: line.productUnitId! },
      });
      expect(unit.availability).toBe("in_stock");
      expect(await reserveProduct(bag.id, cart.id, later())).not.toBeNull();
    });

    it("and never the hold of another basket", async () => {
      const mine = await createGuestCart("mine", ROOT_ORGANIZATION_ID);
      const theirs = await createGuestCart("theirs", ROOT_ORGANIZATION_ID);
      const bag = await product("bag");
      await reserveProduct(bag.id, theirs.id, later());
      expect(await releaseCartHolds(mine.id, bag.id)).toBe(0);
      expect(await prisma.reservation.count({ where: { status: "ACTIVE" } })).toBe(1);
    });
  });

  it("🔴 F-129: signing in keeps the guest's M beside the person's L, and one M of two", async () => {
    const user = await prisma.user.create({ data: { email: "a@x.com" } });
    const shirt = await product("shirt");
    const [m, l] = [await size(shirt, "M"), await size(shirt, "L")];
    const own = await createUserCart(user.id, ROOT_ORGANIZATION_ID);
    await addCartLine(own.id, shirt.id, 1000, l);
    const guest = await createGuestCart("t", ROOT_ORGANIZATION_ID);
    await addCartLine(guest.id, shirt.id, 1000, m);
    await addCartLine(guest.id, shirt.id, 1000, l);

    const merged = await mergeGuestIntoUser("t", user.id, ROOT_ORGANIZATION_ID);
    expect(merged.lines.map((line) => line.productUnitId).sort()).toEqual([m, l].sort());
  });

  it("🔴 F-132: a code keeps the rules it was entered under", async () => {
    const user = await prisma.user.create({ data: { email: "a@x.com" } });
    const guest = await createGuestCart("t", ROOT_ORGANIZATION_ID);
    const { id: couponId } = await coupon("TEN");
    const { rulebookId } = await prisma.coupon.findUniqueOrThrow({ where: { id: couponId } });
    const version = await prisma.couponRulebookVersion.create({
      data: { rulebookId, version: 1, rules: [] },
    });
    await prisma.cartCoupon.create({
      data: { cartId: guest.id, couponId, rulebookVersionId: version.id },
    });
    const merged = await mergeGuestIntoUser("t", user.id, ROOT_ORGANIZATION_ID);
    expect(merged.coupons.map((row) => row.rulebookVersionId)).toEqual([version.id]);
  });

  it("🔴 F-130: what an order bought leaves the basket, and what came later stays", async () => {
    const cart = await createGuestCart("t", ROOT_ORGANIZATION_ID);
    const [bag, later1] = [await product("bag"), await product("later")];
    const bought = await addCartLine(cart.id, bag.id, 1000);
    const kept = await addCartLine(cart.id, later1.id, 1000);
    await prisma.cart.update({ where: { id: cart.id }, data: { giftPackaging: true, note: "x" } });
    const box = await prisma.giftPackagingOption.create({ data: { key: "box", name: "Box" } });
    await prisma.cartGiftPackaging.create({ data: { cartId: cart.id, optionId: box.id } });
    const take = (line: typeof bought) =>
      prisma.$transaction((tx) =>
        takeOrderOutOfCart(cart.id, { id: randomUUID(), lines: [line] }, tx),
      );

    await take(bought);
    expect(await cartOf(cart.id)).toMatchObject({ lines: [{ id: kept.id }], note: "x" });
    // A basket with something left keeps its wrapping, which box included.
    expect(await prisma.cartGiftPackaging.count({ where: { cartId: cart.id } })).toBe(1);
    await take(kept);
    expect(await cartOf(cart.id)).toMatchObject({ lines: [], note: null, giftPackaging: false });
    // An emptied basket starts afresh: the next one is not wrapped in this box.
    expect(await prisma.cartGiftPackaging.count({ where: { cartId: cart.id } })).toBe(0);
  });

  it("🔴 F-142: a basket past the last bounded tier pays the last tier", () => {
    const quote = (subtotalMinor: number) =>
      quoteShipping(
        [
          {
            type: "tiered_by_price",
            config: {
              tiers: [
                { upToMinor: 1000, amountMinor: 500 },
                { upToMinor: 5000, amountMinor: 300 },
              ],
            },
          },
        ] as never,
        { currency: { code: "EUR", minorUnit: 2 }, subtotalMinor, lines: [] } as never,
        null,
      ).amountMinor;
    expect([quote(900), quote(5000), quote(5001)]).toEqual([500, 300, 300]);
  });
});
