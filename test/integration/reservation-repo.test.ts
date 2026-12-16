import { beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  findActiveReservationForProduct,
  markProductSold,
  reassignActiveReservations,
  releaseExpiredReservations,
  releaseProduct,
  reserveProduct,
} from "../../src/repositories/cart/reservation.repository.js";

// T5.2 — unique reference, guarded availability transitions, and expiry release.

async function makeProduct(slug: string, reference: string | null, availability = "in_stock") {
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
      data: { price_cents: 100000, availability, ...(reference ? { reference } : {}) },
    },
  });
}

const availabilityOf = async (id: string) =>
  ((await prisma.entry.findUnique({ where: { id } }))?.data as { availability?: string })
    .availability;

describe("reservation repository (T5.2)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("a reference is claimed by one translation group, not by one row (#533)", async () => {
    // This used to assert a unique index on `entries((data->>'reference'))`,
    // written directly here with `prisma.entry.create`. That index was removed:
    // it was scoped by neither locale nor translation group, so it refused a
    // product's OWN translation — the same product, therefore the same code.
    //
    // The guarantee moved to `EntryFieldClaim`, whose primary key states the
    // rule exactly: within one ORGANISATION (M33 T33.5a), one group may hold a
    // given (field, value). Two different products asking for one code is a
    // primary-key violation from Postgres, not a check a race could slip past.
    await prisma.entryFieldClaim.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        fieldKey: "reference",
        value: "DUP-1",
        translationGroupId: "group-a",
      },
    });
    await expect(
      prisma.entryFieldClaim.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          fieldKey: "reference",
          value: "DUP-1",
          translationGroupId: "group-b",
        },
      }),
    ).rejects.toThrow();

    // The SAME group re-stating its claim is not a conflict — that is what makes
    // a translation possible.
    await expect(
      prisma.entryFieldClaim.upsert({
        where: {
          organizationId_fieldKey_value: {
            organizationId: ROOT_ORGANIZATION_ID,
            fieldKey: "reference",
            value: "DUP-1",
          },
        },
        update: { translationGroupId: "group-a" },
        create: {
          organizationId: ROOT_ORGANIZATION_ID,
          fieldKey: "reference",
          value: "DUP-1",
          translationGroupId: "group-a",
        },
      }),
    ).resolves.toBeTruthy();

    // Releasing frees the code for another product.
    await prisma.entryFieldClaim.delete({
      where: {
        organizationId_fieldKey_value: {
          organizationId: ROOT_ORGANIZATION_ID,
          fieldKey: "reference",
          value: "DUP-1",
        },
      },
    });
    await expect(
      prisma.entryFieldClaim.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          fieldKey: "reference",
          value: "DUP-1",
          translationGroupId: "group-b",
        },
      }),
    ).resolves.toBeTruthy();
  });

  it("reserves an in_stock piece and refuses a second reserve", async () => {
    const p = await makeProduct("watch", "R1");
    const future = new Date(Date.now() + 48 * 3600_000);

    const res = await reserveProduct(p.id, null, future);
    expect(res).not.toBeNull();
    expect(await availabilityOf(p.id)).toBe("reserved");
    expect((await findActiveReservationForProduct(p.id))?.id).toBe(res!.id);

    // Guard: reserving an already-reserved piece yields null (no state change).
    expect(await reserveProduct(p.id, null, future)).toBeNull();
  });

  it("the release worker returns expired holds to in_stock, idempotently", async () => {
    const p = await makeProduct("bag", "R2");
    // A hold that already expired.
    await reserveProduct(p.id, null, new Date(Date.now() - 1000));
    expect(await availabilityOf(p.id)).toBe("reserved");

    expect(await releaseExpiredReservations()).toBe(1);
    expect(await availabilityOf(p.id)).toBe("in_stock");
    expect(await findActiveReservationForProduct(p.id)).toBeNull();

    // Second sweep finds nothing.
    expect(await releaseExpiredReservations()).toBe(0);
  });

  it("does not release a still-valid hold", async () => {
    const p = await makeProduct("ring", "R3");
    await reserveProduct(p.id, null, new Date(Date.now() + 3600_000));
    expect(await releaseExpiredReservations()).toBe(0);
    expect(await availabilityOf(p.id)).toBe("reserved");
  });

  it("releaseProduct is idempotent and returns the piece to stock", async () => {
    const p = await makeProduct("cuff", "R4");
    await reserveProduct(p.id, null, new Date(Date.now() + 3600_000));

    expect(await releaseProduct(p.id)).toBe(true);
    expect(await availabilityOf(p.id)).toBe("in_stock");
    expect(await releaseProduct(p.id)).toBe(false); // nothing active anymore
  });

  it("markProductSold is terminal — a sold piece can't be reserved", async () => {
    const p = await makeProduct("clutch", "R5");
    expect(await markProductSold(p.id)).toBe(true);
    expect(await availabilityOf(p.id)).toBe("sold");
    expect(await reserveProduct(p.id, null, new Date(Date.now() + 3600_000))).toBeNull();
    expect(await markProductSold(p.id)).toBe(false); // already sold
  });

  it("blocks a second ACTIVE hold on the same product (partial unique index)", async () => {
    const p = await makeProduct("belt", "R6");
    await reserveProduct(p.id, null, new Date(Date.now() + 3600_000));
    // M38 T38.1d moved the index from the product to the UNIT, so the hold this
    // forges has to name one. The guarantee under test is unchanged, and it is
    // now stated about the row that actually gets sold.
    const unit = await prisma.productUnit.findFirstOrThrow({
      where: { translationGroupId: p.translationGroupId },
    });
    await expect(
      prisma.reservation.create({
        data: {
          productEntryId: p.id,
          productUnitId: unit.id,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      }),
    ).rejects.toThrow();
  });

  it("reassigns active holds from a guest cart to the user cart (merge)", async () => {
    const p = await makeProduct("scarf", "R7");
    const guest = await prisma.cart.create({ data: { token: "g" } });
    const user = await prisma.cart.create({ data: {} });
    await reserveProduct(p.id, guest.id, new Date(Date.now() + 3600_000));

    expect(await reassignActiveReservations(guest.id, user.id)).toBe(1);
    expect((await findActiveReservationForProduct(p.id))?.cartId).toBe(user.id);
  });
});
