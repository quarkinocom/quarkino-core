import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { offeredAvailability } = await import("../../src/utils/unit-on-offer-sql.js");
const { stateUnitOfferChanges } =
  await import("../../src/services/inventory/unit-offer-changes.service.js");
const { reserveProduct, releaseProduct, settleCountedAvailability } =
  await import("../../src/repositories/cart/reservation.repository.js");
const { holdComponents, releaseComponents, setComponents } =
  await import("../../src/services/inventory/composites.js");
const { recordMovement, resyncCachedBalance } =
  await import("../../src/services/inventory/ledger.js");
const { adjustUnitStock } = await import("../../src/services/inventory/stock-adjust.service.js");
const { setUnitThresholds } = await import("../../src/services/inventory/unit-admin.service.js");
const { createVariant, retireUnit } =
  await import("../../src/services/inventory/variant-admin.service.js");
const { ensureImplicitUnit, mirrorAvailabilityToUnits, mirrorEntryAvailability } =
  await import("../../src/repositories/catalog/product-unit.repository.js");

await composeFirstParty();

/**
 * `commerce.unit.availabilityChanged` (#295, D-016): what a product's units
 * offer, told by the worker from what a trigger on `product_units` noted.
 *
 * 🔴 The claim is that no way of writing a unit is missed, so the second block
 * goes through each place that writes one, by its own function and never by a
 * write of this file's.
 */

interface Told {
  entryId: string;
  slug: string;
  entryLocale: string;
  typeKey: string;
  organizationId: string;
  units: { productUnitId: string; availability: string }[];
}
const told = async (): Promise<Told[]> =>
  (
    await prisma.domainEventOutbox.findMany({
      where: { eventKey: "commerce.unit.availabilityChanged" },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
    })
  ).map((row) => row.payload as unknown as Told);
const pending = () => prisma.productUnitOfferChange.findMany();
/** What the next run tells, as unit and word, and nothing told before it. */
async function run(): Promise<[string, string][]> {
  await prisma.domainEventOutbox.deleteMany();
  await stateUnitOfferChanges();
  return (await told()).flatMap((event) =>
    event.units.map((unit): [string, string] => [unit.productUnitId, unit.availability]),
  );
}

let contentTypeId: string;
let actorId: string;
beforeEach(async () => {
  await resetDatabase();
  contentTypeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
  actorId = (await prisma.user.create({ data: { email: "stock@example.test", role: "ADMIN" } })).id;
});

const page = (slug: string, extra: Record<string, unknown> = {}) =>
  prisma.entry.create({
    data: {
      contentTypeId,
      title: slug,
      slug,
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000 },
      ...extra,
    },
  });
const piece = async () =>
  (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } })).id;

/** A published product with one unit, and nothing of its making left to tell. */
async function product(slug: string, unit: Record<string, unknown> = {}) {
  const entry = await page(slug);
  const own = await prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId: entry.translationGroupId,
      unitOfMeasureId: await piece(),
      quantity: 1,
      ...unit,
    },
  });
  await prisma.productUnitOfferChange.deleteMany();
  return { entryId: entry.id, group: entry.translationGroupId, unitId: own.id };
}
const soon = () => new Date(Date.now() + 60_000);
const set = (id: string, data: Record<string, unknown>) =>
  prisma.productUnit.update({ where: { id }, data });

describe("what is told", () => {
  it("🔴 one event names the page and every unit of it that changed, and never a quantity", async () => {
    const one = await product("shirt", { isImplicit: false, optionSignature: "size=m" });
    const other = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId: one.group,
        unitOfMeasureId: await piece(),
        isImplicit: false,
        optionSignature: "size=l",
        position: 1,
      },
    });
    await prisma.productUnitOfferChange.deleteMany();
    await set(one.unitId, { availability: "sold" });
    await set(other.id, { availability: "reserved" });

    expect(await stateUnitOfferChanges()).toBe(1);
    expect(await told()).toEqual([
      {
        entryId: one.entryId,
        organizationId: ROOT_ORGANIZATION_ID,
        typeKey: "product",
        slug: "shirt",
        entryLocale: "en",
        units: [
          { productUnitId: one.unitId, availability: "sold" },
          { productUnitId: other.id, availability: "reserved" },
        ],
      },
    ]);
    expect(await pending()).toEqual([]);
    expect(await stateUnitOfferChanges()).toBe(0);
  });

  it("each published language has its own page; a draft, and a product nobody can read, have none", async () => {
    const lamp = await product("lamp");
    await page("cheragh", { locale: "fa", translationGroupId: lamp.group });
    await page("lampe", { locale: "de", translationGroupId: lamp.group, status: "DRAFT" });
    const hidden = await product("hidden");
    await prisma.entry.update({ where: { id: hidden.entryId }, data: { status: "DRAFT" } });
    await set(lamp.unitId, { availability: "sold" });
    await set(hidden.unitId, { availability: "sold" });

    expect(await stateUnitOfferChanges()).toBe(2);
    expect((await told()).map((event) => [event.entryLocale, event.slug])).toEqual([
      ["en", "lamp"],
      ["fa", "cheragh"],
    ]);
    // …and the change nobody could see is not kept for later.
    expect(await pending()).toEqual([]);
  });

  it("🔴 a hold that came and went between two runs says nothing; one that stays is told once", async () => {
    const { entryId, unitId } = await product("vase");
    for (let i = 0; i < 5; i += 1) {
      expect(await reserveProduct(entryId, null, soon())).not.toBeNull();
      expect(await releaseProduct(entryId)).toBe(true);
    }
    expect(await pending()).toHaveLength(1);
    expect(await run()).toEqual([]);

    await reserveProduct(entryId, null, soon());
    expect(await run()).toEqual([[unitId, "reserved"]]);
    expect(await run()).toEqual([]);
  });

  it("a write that moves no offer notes nothing: a count, a warning threshold, a position", async () => {
    const { unitId } = await product("bowl", { tracksQuantity: true, quantity: 9 });
    await set(unitId, { quantity: 8, lowStockThreshold: 3, position: 4 });
    expect(await pending()).toEqual([]);
  });

  it("the rule in SQL is the one a reader's answer is made by", async () => {
    for (const availability of ["in_stock", "reserved", "sold"]) {
      for (const quantity of [0, 2, 3]) {
        for (const stopSellThreshold of [null, 0, 2]) {
          const [row] = await prisma.$queryRaw<{ offer: string }[]>`
            SELECT product_unit_offer(${availability}, ${quantity}::int, ${stopSellThreshold}::int, NULL) AS offer`;
          expect(row!.offer, `${availability} ${quantity} ${stopSellThreshold}`).toBe(
            offeredAvailability({ availability, quantity, stopSellThreshold }),
          );
        }
      }
    }
  });

  it("🔴 a write that has not committed when the run passes is told by the next one, not lost", async () => {
    const { unitId } = await product("chair");
    // A change is pending, and a second write of the unit is under way: the
    // trigger found the pending row and added nothing.
    await set(unitId, { availability: "reserved" });
    let wrote!: () => void;
    let mayCommit!: () => void;
    const written = new Promise<void>((resolve) => (wrote = resolve));
    const commit = new Promise<void>((resolve) => (mayCommit = resolve));
    const writer = prisma.$transaction(async (tx) => {
      await tx.productUnit.update({ where: { id: unitId }, data: { availability: "sold" } });
      wrote();
      await commit;
    });
    await written;
    const during = await run();
    mayCommit();
    await writer;
    expect(during).toEqual([]);
    expect(await run()).toEqual([[unitId, "sold"]]);
  });

  it("nobody draining it, the table holds one row for a unit at most", async () => {
    const { unitId } = await product("table");
    for (const availability of ["reserved", "in_stock", "sold", "in_stock", "sold"]) {
      await set(unitId, { availability });
    }
    expect(await pending()).toMatchObject([{ productUnitId: unitId, offeredBefore: "in_stock" }]);
    await prisma.productUnit.delete({ where: { id: unitId } });
    expect(await pending()).toEqual([]);
  });
});

describe("🔴 every place that writes a unit", () => {
  const access = rootAccess();

  it("a single piece held and released (`moveUnitAvailability`)", async () => {
    const { entryId, unitId } = await product("a");
    await reserveProduct(entryId, null, soon());
    expect(await run()).toEqual([[unitId, "reserved"]]);
    await releaseProduct(entryId);
    expect(await run()).toEqual([[unitId, "in_stock"]]);
  });

  it("a counted unit held whole (`settleCountedUnit`), and settled after a count", async () => {
    const { entryId, unitId } = await product("b", { tracksQuantity: true, quantity: 2 });
    const hold = { productEntryId: entryId, productUnitId: unitId };
    await reserveProduct({ ...hold, quantity: 1 }, null, soon());
    expect(await run(), "one of two held offers what it did").toEqual([]);
    await reserveProduct({ ...hold, quantity: 1 }, null, soon());
    expect(await run()).toEqual([[unitId, "reserved"]]);
    await prisma.reservation.deleteMany();
    await prisma.$transaction((tx) => settleCountedAvailability(tx, unitId));
    expect(await run()).toEqual([[unitId, "in_stock"]]);
  });

  it("a stock movement and a resync of the balance, across a stop-sell threshold (`ledger.ts`)", async () => {
    const { unitId } = await product("c", {
      tracksQuantity: true,
      quantity: 0,
      stopSellThreshold: 2,
    });
    await prisma.$transaction((tx) =>
      recordMovement(tx, {
        productUnitId: unitId,
        quantity: 5,
        kind: "stock_in",
        reasonKey: "delivery",
      }),
    );
    expect(await run()).toEqual([[unitId, "in_stock"]]);
    // The balance drifted, and the resync puts the ledger's back.
    await set(unitId, { quantity: 1 });
    expect(await run()).toEqual([[unitId, "sold"]]);
    await prisma.$transaction((tx) => resyncCachedBalance(tx, unitId));
    expect(await run()).toEqual([[unitId, "in_stock"]]);
  });

  it("an operator's adjustment (`adjustUnitStock`)", async () => {
    const { unitId } = await product("d", {
      tracksQuantity: true,
      quantity: 0,
      availability: "sold",
    });
    await adjustUnitStock(unitId, { quantity: 3, reasonKey: "delivery" }, access, actorId);
    expect(await run()).toEqual([[unitId, "in_stock"]]);
  });

  it("a set's parts, held and given back (`composites.ts`)", async () => {
    const box = await product("box", { tracksQuantity: true, quantity: 0 });
    const part = await product("part", {
      tracksQuantity: true,
      quantity: 3,
      stopSellThreshold: 1,
    });
    await setComponents(box.unitId, [{ componentUnitId: part.unitId, quantity: 2 }]);
    await prisma.$transaction((tx) => holdComponents(tx, box.unitId));
    expect(await run()).toEqual([[part.unitId, "sold"]]);
    await prisma.$transaction((tx) => releaseComponents(tx, box.unitId));
    expect(await run()).toEqual([[part.unitId, "in_stock"]]);
  });

  it("a stop-sell threshold, which moves the offer and not the count (`setUnitThresholds`)", async () => {
    const { unitId } = await product("e", { tracksQuantity: true, quantity: 3 });
    await setUnitThresholds(unitId, { stopSellThreshold: 3 }, access, actorId);
    expect(await run()).toEqual([[unitId, "sold"]]);
  });

  it("an availability written on the entry (`mirrorAvailabilityToUnits`, `mirrorEntryAvailability`)", async () => {
    const { entryId, unitId } = await product("f");
    await prisma.$transaction((tx) => mirrorAvailabilityToUnits(entryId, "sold", tx));
    expect(await run()).toEqual([[unitId, "sold"]]);
    await prisma.$transaction((tx) =>
      mirrorEntryAvailability(
        tx,
        entryId,
        { data: { availability: "sold" } },
        { data: { availability: "in_stock" } },
      ),
    );
    expect(await run()).toEqual([[unitId, "in_stock"]]);
  });

  it("a variant made, the product's own unit becoming the first, and one retired (`variant-admin.service.ts`)", async () => {
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: "size",
        label: "Size",
        type: "SELECT",
        config: { options: [{ value: "m" }, { value: "l" }], variantOption: true },
      },
    });
    await prisma.contentTypeField.create({ data: { contentTypeId, fieldId: field.id } });
    const { id: entryId } = await page("g");
    const own = await ensureImplicitUnit(entryId);
    expect(await run(), "a unit minted as the product already read is no news").toEqual([]);

    const make = async (size: string) =>
      (await createVariant(entryId, { optionValues: { size }, code: size }, access, actorId)).unit
        .id;
    expect(await make("m")).toBe(own.id);
    expect(await run()).toEqual([[own.id, "in_stock"]]);
    const large = await make("l");
    const [made] = await run();
    expect(made?.[0]).toBe(large);
    await retireUnit(large, { reason: "gone" }, access, actorId);
    expect(await run()).toEqual([[large, "retired"]]);
  });
});
