import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { cartAbandonedScanner } from "../../src/services/notifications/reminders/scanners.js";

const HOUR = 60 * 60 * 1000;

/**
 * 🔴 A cart holding only lines saved for later is not a basket left at the
 * till: the abandoned-basket reminder finds it, counts it and keeps it due by
 * its basket lines alone.
 */
describe("the abandoned-basket reminder reads the basket, not the saved lines", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  async function idleCart(lines: { saved: boolean }[]): Promise<string> {
    const type = await prisma.contentType.upsert({
      where: { key: "thing" },
      update: {},
      create: { key: "thing", name: "Thing", kind: "COLLECTION" },
    });
    const cart = await prisma.cart.create({
      data: { token: `cookie-${lines.length}-${Math.random()}` },
    });
    for (const [index, line] of lines.entries()) {
      const product = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "Thing",
          slug: `thing-${cart.id}-${index}`,
          data: {},
        },
      });
      await prisma.cartLine.create({
        data: {
          cartId: cart.id,
          productEntryId: product.id,
          unitPriceCents: 1000,
          saved: line.saved,
        },
      });
    }
    await prisma.cart.update({
      where: { id: cart.id },
      data: { updatedAt: new Date(Date.now() - 3 * HOUR) },
    });
    return cart.id;
  }

  const scan = () =>
    cartAbandonedScanner.scan({
      reminderKey: "cart.abandoned",
      now: new Date(),
      offsetMinutes: 60,
      limit: 10,
    });

  it("a cart of saved lines alone is not found, not due, and counts nothing", async () => {
    const savedOnly = await idleCart([{ saved: true }, { saved: true }]);
    const mixed = await idleCart([{ saved: false }, { saved: true }]);

    expect((await scan()).map((due) => due.subjectId)).toEqual([mixed]);
    const now = new Date();
    expect(await cartAbandonedScanner.stillDue(savedOnly, now)).toMatchObject({ due: false });
    expect(await cartAbandonedScanner.stillDue(mixed, now)).toMatchObject({ due: true });
    expect(await cartAbandonedScanner.message(mixed, now)).toMatchObject({
      message: { context: { itemCount: "1" } },
    });
  });
});
