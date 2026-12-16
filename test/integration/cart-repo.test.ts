import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  addCartLine,
  createGuestCart,
  findCartByToken,
  findCartByUserId,
  mergeGuestIntoUser,
  removeCartLine,
  updateCartFlags,
} from "../../src/repositories/cart/cart.repository.js";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";

// T5.1 — cart + line persistence and the transactional guest→user merge.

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

describe("cart repository (T5.1)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("creates a guest cart addressed by its token", async () => {
    const created = await createGuestCart("tok-123", ROOT_ORGANIZATION_ID);
    expect(created.token).toBe("tok-123");
    expect(created.userId).toBeNull();
    expect(created.lines).toEqual([]);

    const found = await findCartByToken("tok-123", ROOT_ORGANIZATION_ID);
    expect(found?.id).toBe(created.id);
  });

  it("adds lines with a price snapshot and rejects the same piece twice", async () => {
    const cart = await createGuestCart("tok-a", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("house-1", 320000);

    const line = await addCartLine(cart.id, p.id, 320000);
    expect(line.unitPriceCents).toBe(320000);

    // The (cartId, productEntryId) unique constraint blocks a duplicate.
    await expect(addCartLine(cart.id, p.id, 320000)).rejects.toMatchObject({ code: "P2002" });

    const found = await findCartByToken("tok-a", ROOT_ORGANIZATION_ID);
    expect(found?.lines).toHaveLength(1);
  });

  it("removes a line scoped to the cart", async () => {
    const cart = await createGuestCart("tok-b", ROOT_ORGANIZATION_ID);
    const p = await makeProduct("second-1", 240000);
    await addCartLine(cart.id, p.id, 240000);

    expect(await removeCartLine(cart.id, p.id)).toBe(1);
    expect(await removeCartLine(cart.id, p.id)).toBe(0); // already gone
    expect((await findCartByToken("tok-b", ROOT_ORGANIZATION_ID))?.lines).toHaveLength(0);
  });

  it("sets cart-level flags (gift / note / coupon)", async () => {
    const cart = await createGuestCart("tok-c", ROOT_ORGANIZATION_ID);
    const updated = await updateCartFlags(cart.id, {
      giftPackaging: true,
      note: "Please gift-wrap",
    });
    expect(updated.giftPackaging).toBe(true);
    expect(updated.note).toBe("Please gift-wrap");
  });

  it("merges a guest cart into the user's, deduping shared pieces", async () => {
    const user = await prisma.user.create({ data: { email: "buyer@x.com" } });
    // Create the shared "product" content type up front so the concurrent
    // makeProduct() calls below each hit the upsert's found/update path — three
    // parallel creates of the same unique key would otherwise race to a P2002.
    await prisma.contentType.upsert({
      where: { key: "product" },
      update: {},
      create: { key: "product", name: "Product", kind: "COLLECTION" },
    });
    const [p1, p2, shared] = await Promise.all([
      makeProduct("guest-only", 100000),
      makeProduct("user-only", 200000),
      makeProduct("in-both", 300000),
    ]);

    // User already has a cart with two lines.
    const userCart = await prisma.cart.create({ data: { userId: user.id } });
    await addCartLine(userCart.id, p2.id, 200000);
    await addCartLine(userCart.id, shared.id, 300000);

    // Guest cart has one unique line + the shared one.
    const guest = await createGuestCart("guest-tok", ROOT_ORGANIZATION_ID);
    await addCartLine(guest.id, p1.id, 100000);
    await addCartLine(guest.id, shared.id, 300000);

    const merged = await mergeGuestIntoUser("guest-tok", user.id, ROOT_ORGANIZATION_ID);

    // p2 (user), shared (dedup, kept once), p1 (moved) = 3 lines total.
    expect(merged.userId).toBe(user.id);
    expect(merged.lines).toHaveLength(3);
    const ids = merged.lines.map((l) => l.productEntryId).sort();
    expect(ids).toEqual([p1.id, p2.id, shared.id].sort());

    // The guest cart is gone.
    expect(await findCartByToken("guest-tok", ROOT_ORGANIZATION_ID)).toBeNull();
  });

  it("creates the user cart on merge when none exists, and is a no-op without a guest cart", async () => {
    const user = await prisma.user.create({ data: { email: "fresh@x.com" } });

    // No guest cart, no user cart → creates an empty user cart.
    const created = await mergeGuestIntoUser("nonexistent", user.id, ROOT_ORGANIZATION_ID);
    expect(created.userId).toBe(user.id);
    expect(created.lines).toEqual([]);
    expect(await findCartByUserId(user.id, ROOT_ORGANIZATION_ID)).not.toBeNull();
  });

  it("carries the guest gift flag onto a user cart that hasn't set it", async () => {
    const user = await prisma.user.create({ data: { email: "gift@x.com" } });
    const guest = await createGuestCart("g2", ROOT_ORGANIZATION_ID);
    await updateCartFlags(guest.id, { giftPackaging: true });

    const merged = await mergeGuestIntoUser("g2", user.id, ROOT_ORGANIZATION_ID);
    expect(merged.giftPackaging).toBe(true);
  });
});
