import { beforeEach, describe, expect, it } from "vitest";

/**
 * Calls content makes about an entry, which commerce wraps (M79):
 * `content.entry.afterSave`, where a product's units follow an availability
 * edited by hand, and `content.entry.readVariants`, where a product's page is
 * given its variants; and `content.entry.readOffers`, where the products on a
 * curated list are given their price. Content's repository called commerce's unit repository,
 * and its page read commerce's variant read; each now calls its own point and
 * names neither. Held with commerce composed and without it.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { FIRST_PARTY_UNITS } = await import("../../src/modules/first-party-units.js");
const { decorated } = await import("../../src/services/decoration/registry.js");
const { assertDecoratorCallsInner } = await import("../../src/services/decoration/contract.js");
const { ENTRY_AFTER_SAVE, ENTRY_OFFERS_READ, ENTRY_VARIANTS_READ } =
  await import("../../src/modules/content/public/entry-points.js");
const { unitsFollowTheEntry } =
  await import("../../src/services/inventory/entry-availability.decorator.js");
const { variantsOnTheProductPage } = await import("../../src/services/catalog/variant-read.js");
const { offersOnCuratedLists } =
  await import("../../src/services/catalog/entry-offers.decorator.js");
const { updateEntry } = await import("../../src/repositories/content/entry.repository.js");
const { ensureImplicitUnit } =
  await import("../../src/repositories/catalog/product-unit.repository.js");

const compose = (...modules: [string, ...string[]]) =>
  composeSelection(selectModules(modules), undefined);
const kernelOnly = () => composeUnits(FIRST_PARTY_UNITS.filter((unit) => unit.id === "kernel"));

/** Who wraps `target` in a composition, as `owner:key`. */
const wrappers = (composition: ReturnType<typeof compose>, target: string) =>
  composition
    .slot<{ key: string; target: string }>("decorators")
    .owned.filter(({ entry }) => entry.target === target)
    .map(({ owner, entry }) => `${owner}:${entry.key}`);

async function aProduct() {
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "A lamp",
      slug: "a-lamp",
      data: { availability: "in_stock" },
    },
  });
  await ensureImplicitUnit(entry.id);
  return entry;
}

const unitAvailability = async (translationGroupId: string) =>
  (await prisma.productUnit.findMany({ where: { translationGroupId } })).map(
    (unit) => unit.availability,
  );

beforeEach(async () => {
  await resetDatabase();
});

describe("content.entry.afterSave (M79)", () => {
  it("is content's, and commerce's units wrap it only where commerce is composed", () => {
    const withCommerce = compose("content", "commerce");
    expect(withCommerce.slot("decoratables").owned).toContainEqual({
      owner: "content",
      entry: ENTRY_AFTER_SAVE,
    });
    expect(wrappers(withCommerce, ENTRY_AFTER_SAVE.id)).toEqual([
      "commerce:commerce.entry-availability",
    ]);
    expect(wrappers(compose("content"), ENTRY_AFTER_SAVE.id)).toEqual([]);
    const base = async () => {};
    runInComposition(kernelOnly(), () => {
      expect(decorated(ENTRY_AFTER_SAVE, base)).toBe(base);
    });
  });

  it("commerce's decorator calls content's part it wraps", async () => {
    const entry = await aProduct();
    await prisma.$transaction((tx) =>
      assertDecoratorCallsInner(unitsFollowTheEntry, {
        args: [{ tx, entryId: entry.id, before: entry, after: entry }],
        returns: undefined,
      }),
    );
  });

  it("an availability edited on the entry reaches its unit with commerce composed, and not without", async () => {
    const entry = await aProduct();
    await runInComposition(compose("content"), () =>
      updateEntry(entry.id, { data: { availability: "sold" } }),
    );
    // Content alone keeps no units in line: the row a module left is untouched.
    expect(await unitAvailability(entry.translationGroupId)).toEqual(["in_stock"]);

    await runInComposition(compose("content", "commerce"), () =>
      updateEntry(entry.id, { data: { availability: "reserved" } }),
    );
    expect(await unitAvailability(entry.translationGroupId)).toEqual(["reserved"]);
  });
});

describe("content.entry.readVariants (M79)", () => {
  it("is content's, and commerce's variants wrap it only where commerce is composed", () => {
    const withCommerce = compose("content", "commerce");
    expect(withCommerce.slot("decoratables").owned).toContainEqual({
      owner: "content",
      entry: ENTRY_VARIANTS_READ,
    });
    expect(wrappers(withCommerce, ENTRY_VARIANTS_READ.id)).toEqual([
      "commerce:commerce.product-variants",
    ]);
    expect(wrappers(compose("content"), ENTRY_VARIANTS_READ.id)).toEqual([]);
  });

  it("commerce's decorator calls content's part it wraps, and answers what that part answered", async () => {
    const answered = { options: [], variants: [] };
    const query = {
      entry: { id: "no-such-entry", data: {} },
      type: { key: "product", fields: [] } as never,
      currency: null,
      userId: null,
      locale: "en",
    };
    await assertDecoratorCallsInner(variantsOnTheProductPage, {
      args: [query],
      returns: answered,
    });
    // What the wrapped part answered stands: commerce reads its own only where there was none.
    expect(await variantsOnTheProductPage.decorate(async () => answered)(query)).toBe(answered);
    // An entry with no variant on sale has none: the page is left without the keys.
    expect(await variantsOnTheProductPage.decorate(async () => null)(query)).toBeNull();
  });
});

describe("content.entry.readOffers", () => {
  it("is content's, and commerce's prices wrap it only where commerce is composed", () => {
    const withCommerce = compose("content", "commerce");
    expect(withCommerce.slot("decoratables").owned).toContainEqual({
      owner: "content",
      entry: ENTRY_OFFERS_READ,
    });
    expect(wrappers(withCommerce, ENTRY_OFFERS_READ.id)).toEqual([
      "commerce:commerce.product-offers",
    ]);
    expect(wrappers(compose("content"), ENTRY_OFFERS_READ.id)).toEqual([]);
  });

  it("commerce's decorator calls content's part, keeps what it answered, and adds the products alone", async () => {
    const { id } = await aProduct();
    await prisma.entry.update({
      where: { id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    const said = { price: null, priceFrom: null, pricesVary: false, availability: "elsewhere" };
    const query = {
      entries: [
        { id, typeKey: "product" },
        { id: "answered", typeKey: "product" },
        { id: "an-article", typeKey: "article" },
      ],
      userId: null,
      locale: "en",
    };
    const inner = async () => new Map([["answered", said]]);
    const offers = await runInComposition(compose("content", "commerce"), () =>
      offersOnCuratedLists.decorate(inner)(query),
    );
    expect([...offers.keys()].sort()).toEqual(["answered", id].sort());
    expect(offers.get("answered")).toBe(said);
    await assertDecoratorCallsInner(offersOnCuratedLists, {
      args: [{ ...query, entries: [] }],
      returns: new Map(),
    });
  });
});
