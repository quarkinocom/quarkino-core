import { beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "../../src/generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { prisma, resetDatabase } from "../helpers/db.js";
import { ensureImplicitUnit } from "../../src/repositories/catalog/product-unit.repository.js";
import { optionSignature } from "../../src/services/inventory/options.js";
import {
  reserveProduct,
  markProductSold,
} from "../../src/repositories/cart/reservation.repository.js";

/**
 * Carts, reservations and order lines on the unit (M38 T38.1d).
 *
 * AC1 is the one that matters most and the one the breakdown is emphatic about:
 * BUG-WALLET-02 proved that a probabilistic concurrency test proves nothing. So
 * the test below does not race — it FORCES the interleaving with two real
 * connections and an advisory barrier, and would fail deterministically if the
 * guard were removed.
 */
describe("the purchase path points at the unit (M38 T38.1d)", () => {
  let productTypeId: string;

  async function product(slug: string, data: Record<string, unknown> = {}) {
    return prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: slug,
        slug,
        locale: "en",
        status: "PUBLISHED",
        data: { availability: "in_stock", price_cents: 1000, ...data },
      },
    });
  }

  beforeEach(async () => {
    await resetDatabase();
    productTypeId = (
      await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      })
    ).id;
  });

  describe("at most one active hold on a one-of-one unit (AC1)", () => {
    /**
     * Two SEPARATE connections, so both are genuinely concurrent, with the
     * order forced rather than hoped for:
     *
     *   A: BEGIN, reserve (takes the row lock), then waits
     *   B: BEGIN, reserve — blocks on A's lock
     *   A: COMMIT
     *   B: proceeds, and must now see a row that is no longer `in_stock`
     *
     * Exactly one succeeds, every time, for a reason the test controls.
     */
    it("lets exactly one of two forced-concurrent reserves win", async () => {
      const entry = await product("piece");
      const unit = await ensureImplicitUnit(entry.id);

      const url = process.env.DATABASE_URL!;
      const clientA = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      const clientB = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

      /** The guarded update, as the repository performs it. */
      const claim = (client: PrismaClient) =>
        client.$executeRaw`
          UPDATE "product_units" SET availability = 'reserved'
          WHERE id = ${unit.id} AND availability = 'in_stock'`;

      try {
        let aClaimed = 0;
        let bClaimed = 0;

        // A opens a transaction, claims, and holds the lock until told to stop.
        let releaseA!: () => void;
        const aDone = new Promise<void>((resolve) => (releaseA = resolve));
        let announceAClaimed!: () => void;
        const aHasClaimed = new Promise<void>((resolve) => (announceAClaimed = resolve));
        const aTx = clientA.$transaction(async (tx) => {
          aClaimed = await tx.$executeRaw`
            UPDATE "product_units" SET availability = 'reserved'
            WHERE id = ${unit.id} AND availability = 'in_stock'`;
          announceAClaimed();
          await aDone;
        });

        // Wait for the FACT that A has claimed, not for a duration. The row
        // lock exists the moment A's UPDATE returns, so `aHasClaimed` is the
        // real barrier; a sleep only guesses at it, and on a loaded runner the
        // guess is wrong — B fires first, claims the row, and the test fails
        // having proved nothing about the guard it exists to test.
        await aHasClaimed;

        const bTx = (async () => {
          bClaimed = await claim(clientB);
        })();

        releaseA();
        await aTx;
        await bTx;

        expect(aClaimed).toBe(1); // A got there first and claimed it
        expect(bClaimed).toBe(0); // B saw a row that was no longer in_stock
        expect(
          (await prisma.productUnit.findUniqueOrThrow({ where: { id: unit.id } })).availability,
        ).toBe("reserved");
      } finally {
        await clientA.$disconnect();
        await clientB.$disconnect();
      }
    });

    it("refuses a second exclusive hold at the index, not merely in code", async () => {
      const entry = await product("belt");
      const unit = await ensureImplicitUnit(entry.id);
      await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000));
      await expect(
        prisma.reservation.create({
          data: {
            productEntryId: entry.id,
            productUnitId: unit.id,
            expiresAt: new Date(Date.now() + 3_600_000),
          },
        }),
      ).rejects.toThrow();
    });
  });

  it("lets several holds coexist on a quantity-bearing unit (AC3)", async () => {
    const entry = await product("rice");
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.productUnit.update({ where: { id: unit.id }, data: { tracksQuantity: true } });

    // A counted unit's holds are not exclusive, so the partial unique index
    // does not apply to them — which is the whole reason it tests a column of
    // the hold rather than joining to the unit.
    for (let i = 0; i < 3; i += 1) {
      await prisma.reservation.create({
        data: {
          productEntryId: entry.id,
          productUnitId: unit.id,
          exclusive: false,
          quantity: 5,
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
    }
    expect(
      await prisma.reservation.count({ where: { productUnitId: unit.id, status: "ACTIVE" } }),
    ).toBe(3);
  });

  it("holds a SPECIFIC unit, recorded on the reservation (AC4)", async () => {
    const entry = await product("bag");
    const unit = await ensureImplicitUnit(entry.id);
    const hold = await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000));
    const row = await prisma.reservation.findUniqueOrThrow({ where: { id: hold!.id } });
    expect(row.productUnitId).toBe(unit.id);
    expect(row.exclusive).toBe(true);
    expect(row.quantity).toBe(1);
  });

  it("records the unit on a cart line beside the product (AC6)", async () => {
    const entry = await product("tote");
    const cart = await prisma.cart.create({ data: { token: "t-1" } });
    const { addCartLine } = await import("../../src/repositories/cart/cart.repository.js");
    const line = await addCartLine(cart.id, entry.id, 1000);

    const unit = await ensureImplicitUnit(entry.id);
    expect(line.productUnitId).toBe(unit.id);
    expect(line.quantity).toBe(1);

    // The product-level unique is kept, so a piece still occupies one line.
    await expect(addCartLine(cart.id, entry.id, 1000)).rejects.toThrow();
  });

  it("refuses two lines for one unit in a cart (AC6)", async () => {
    const entry = await product("scarf");
    const cart = await prisma.cart.create({ data: { token: "t-2" } });
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.cartLine.create({
      data: {
        cartId: cart.id,
        productEntryId: entry.id,
        productUnitId: unit.id,
        unitPriceCents: 1,
      },
    });
    // A second line naming the same unit, forged past the product-level unique
    // by using a different product id, is still refused by the unit-level one.
    const other = await product("scarf-2");
    await expect(
      prisma.cartLine.create({
        data: {
          cartId: cart.id,
          productEntryId: other.id,
          productUnitId: unit.id,
          unitPriceCents: 1,
        },
      }),
    ).rejects.toThrow();
  });

  it("keeps the order line's snapshot and adds the unit beside it (AC5)", async () => {
    const entry = await product("sold-thing", { reference: "REF-1" });
    const unit = await ensureImplicitUnit(entry.id);
    const order = await prisma.order.create({
      data: {
        orderNumber: "ORD-1",
        email: "a@b.test",
        subtotalCents: 1000,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
        lines: {
          create: {
            productEntryId: entry.id,
            productUnitId: unit.id,
            title: "Sold thing",
            reference: "REF-1",
            unitPriceCents: 1000,
          },
        },
      },
      include: { lines: true },
    });
    const line = order.lines[0]!;
    // The snapshot fields are exactly what they were.
    expect(line).toMatchObject({ title: "Sold thing", reference: "REF-1", unitPriceCents: 1000 });
    expect(line.productUnitId).toBe(unit.id);
    expect(line.quantity).toBe(1);
  });

  it("refuses to delete a unit an order line references (T38.1b AC6)", async () => {
    const entry = await product("archived");
    const unit = await ensureImplicitUnit(entry.id);
    await prisma.order.create({
      data: {
        orderNumber: "ORD-2",
        email: "a@b.test",
        subtotalCents: 1,
        totalCents: 1,
        netCents: 1,
        vatCents: 0,
        lines: {
          create: { productUnitId: unit.id, title: "x", unitPriceCents: 1 },
        },
      },
    });
    // RESTRICT, so the history of what was sold cannot be erased by tidying up
    // the catalog.
    await expect(prisma.productUnit.delete({ where: { id: unit.id } })).rejects.toThrow();
  });

  it("keeps the entry's public availability in step with its units", async () => {
    const entry = await product("projected");
    await ensureImplicitUnit(entry.id);
    const entryAvailability = async () =>
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).data as {
          availability?: string;
        }
      ).availability;

    expect(await entryAvailability()).toBe("in_stock");
    await reserveProduct(entry.id, null, new Date(Date.now() + 3_600_000));
    expect(await entryAvailability()).toBe("reserved");
    await markProductSold(entry.id);
    expect(await entryAvailability()).toBe("sold");
  });

  it("projects the most available of several units onto the entry", async () => {
    const entry = await product("multi");
    const implicit = await ensureImplicitUnit(entry.id);
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: implicit.id } });
    const second = await prisma.productUnit.create({
      data: {
        organizationId: entry.organizationId,
        translationGroupId: entry.translationGroupId,
        unitOfMeasureId: row.unitOfMeasureId,
        isImplicit: false,
        position: 1,
        // A second unit is another combination: one product holds each once (M79 T79.2).
        optionValues: { size: "42" },
        optionSignature: optionSignature({ size: "42" }),
      },
    });

    const entryAvailability = async () =>
      (
        (await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).data as {
          availability?: string;
        }
      ).availability;

    // Selling one of two leaves the product still buyable.
    await markProductSold(entry.id);
    expect(await entryAvailability()).toBe("in_stock");

    await prisma.productUnit.update({ where: { id: second.id }, data: { availability: "sold" } });
    // Re-project by moving something: the last unit going takes the product with it.
    await prisma.productUnit.update({
      where: { id: implicit.id },
      data: { availability: "in_stock" },
    });
    await markProductSold(entry.id);
    expect(await entryAvailability()).toBe("sold");
  });

  it("leaves a retired unit out of what the entry says, whatever stock it shows (M79 T79.2)", async () => {
    const entry = await product("retired");
    const implicit = await ensureImplicitUnit(entry.id);
    const row = await prisma.productUnit.findUniqueOrThrow({ where: { id: implicit.id } });
    await prisma.productUnit.create({
      data: {
        organizationId: entry.organizationId,
        translationGroupId: entry.translationGroupId,
        unitOfMeasureId: row.unitOfMeasureId,
        isImplicit: false,
        position: 1,
        optionValues: { size: "42" },
        optionSignature: optionSignature({ size: "42" }),
        availability: "in_stock",
        retiredAt: new Date(),
      },
    });

    // The one unit on offer is sold, and the retired one in stock is not a reason to say otherwise.
    await markProductSold(entry.id);
    const data = (await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).data;
    expect((data as { availability?: string }).availability).toBe("sold");
  });
});
