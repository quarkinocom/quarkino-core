import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";
import { useLocalMedia } from "../helpers/local-media.js";

/**
 * The `shop` recipe (M71 T71.9): a shop on top of `corporate-site`, applied
 * on an installed instance, sold from through the real checkout, and taken
 * back. It asserts what the shop IS and what it charges, never its words.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const mockNotify = vi.hoisted(() => ({ notify: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { bootstrapInstance } = await import("../../src/data/bootstrap/bootstrap.js");
const { applyRecipe, planRecipe, removeRecipe } = await import("../../src/recipes/engine.js");
const { loadFirstPartyRecipe } = await import("../../src/recipes/first-party.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { cartCookie } = await import("../endpoint/checkout/_fixtures.js");
const { FACTS_STATED, expectIdempotent, expectRemovedWithoutTrace } =
  await import("../helpers/recipe-parity.js");

// The features are the units' (M76 D76.4): this file reads them with no app.
await composeFirstParty();

// The recipes here name placeholder images, which are stored when they are (#192).
useLocalMedia();

const shop = () => loadFirstPartyRecipe("shop")!;
const corporateSite = () => loadFirstPartyRecipe("corporate-site")!;

type Totals = Record<
  "subtotalCents" | "shippingCents" | "netCents" | "vatCents" | "totalCents",
  number
> & { currency: string };

/** Install a fresh instance, with a customer to buy as. */
async function install(site: { baseCurrency?: string } = {}): Promise<void> {
  await resetDatabase();
  const installed = await bootstrapInstance(
    prisma,
    { owner: { email: "owner@install.example.test" }, site },
    { modules: "all" },
  );
  if (installed.alreadyBootstrapped) throw new Error("expected a fresh instance");
  expect(installed.sync.ok, JSON.stringify(installed.sync.failed)).toBe(true);
  await prisma.user.create({
    data: { email: "buyer@shop.example.test", firstName: "Bo", emailVerifiedAt: new Date() },
  });
}

/** Buy the featured product, delivered to `countryCode`, and read the order's money back. */
async function checkoutFeatured(address: Record<string, string>): Promise<Totals> {
  const app = await buildApp();
  await app.ready();
  try {
    const product = await prisma.entry.findFirstOrThrow({
      where: { contentType: { key: "product" }, data: { path: ["featured"], equals: true } },
    });
    const method = await prisma.shippingMethod.findUniqueOrThrow({
      where: { key: "standard_delivery" },
    });
    const buyer = await prisma.user.findUniqueOrThrow({
      where: { email: "buyer@shop.example.test" },
    });
    const cookie = [
      `access_token=${app.jwt.sign({ userId: buyer.id })}`,
      cartCookie(await app.inject({ method: "GET", url: "/cart" })),
    ].join("; ");
    const added = await app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId: product.id },
    });
    expect(added.statusCode, added.body.slice(0, 300)).toBeLessThan(300);
    const placed = await app.inject({
      method: "POST",
      url: "/checkout",
      headers: { cookie },
      payload: { shippingMethodId: method.id, address, consentAccepted: true },
    });
    expect(placed.statusCode, placed.body.slice(0, 300)).toBeLessThan(300);
    return await prisma.order.findUniqueOrThrow({
      where: { id: (placed.json() as { order: { id: string } }).order.id },
      select: {
        subtotalCents: true,
        shippingCents: true,
        netCents: true,
        vatCents: true,
        totalCents: true,
        currency: true,
      },
    });
  } finally {
    await app.close();
  }
}

afterAll(async () => {
  await resetDatabase();
});

describe("the shop recipe, with its defaults (M71 T71.9)", () => {
  beforeAll(async () => {
    await install();
    await applyRecipe(corporateSite(), { modules: "all" });
  }, 120_000);

  it("builds a shop: six products, four physical and two digital, with their brands and collections", async () => {
    await applyRecipe(shop(), { modules: "all" });
    try {
      const products = await prisma.entry.findMany({
        where: { contentType: { key: "product" }, deletedAt: null },
        select: { slug: true, status: true, data: true },
        orderBy: { slug: "asc" },
      });
      expect(
        products.map((product) => [
          product.slug,
          product.status,
          (product.data as { product_kind: string }).product_kind,
        ]),
      ).toEqual([
        ["canvas-tote", "PUBLISHED", "PHYSICAL"],
        ["ceramic-mug", "PUBLISHED", "PHYSICAL"],
        ["floor-lamp", "PUBLISHED", "PHYSICAL"],
        ["notebook", "PUBLISHED", "PHYSICAL"],
        ["print-file", "PUBLISHED", "DIGITAL"],
        ["wallpaper-pack", "PUBLISHED", "DIGITAL"],
      ]);
      // A digital product carries the file its buyer is granted.
      for (const digital of products.slice(4)) {
        const downloads = (digital.data as { downloads: Array<{ assetId: string }> }).downloads;
        expect(downloads).toHaveLength(1);
        expect(await prisma.asset.count({ where: { id: downloads[0]!.assetId } })).toBe(1);
      }
      // Every product names a brand and at least one collection, by reference.
      expect(await prisma.entryReference.count({ where: { fieldKey: "brand" } })).toBe(6);
      expect(await prisma.entry.count({ where: { contentType: { key: "collection" } } })).toBe(4);

      // The form reads as the catalogue laid it out: the minimum's fields keep
      // their positions, and the recipe's fill the places around them.
      const form = await prisma.contentTypeField.findMany({
        where: { contentType: { key: "product" } },
        select: { field: { select: { key: true } } },
        orderBy: { sortOrder: "asc" },
      });
      expect(form.map((attached) => attached.field.key)).toEqual([
        "excerpt",
        "body",
        "price_cents",
        "compare_at_cents",
        "availability",
        "quantity",
        "featured",
        "best_seller",
        "product_kind",
        "brand",
        "collections",
        "color",
        "material",
        "condition",
        "tagline",
        "reference",
        "origin",
        "dimensions",
        "highlights",
        "gallery",
        "product_media",
        "downloads",
        "care_guidance",
        "featured_image",
      ]);

      // One delivery method, the EU free, and one tax rate for every destination.
      const zones = await prisma.shippingZone.findMany({ include: { rates: true } });
      expect(
        zones.map((zone) => [zone.key, zone.name, zone.matchesUnion, zone.rates.length]),
      ).toEqual([["european_union", "European Union", true, 1]]);
      expect(zones[0]!.rates[0]!.amountMinor).toBe(0);
      const tax = await prisma.taxZone.findUniqueOrThrow({
        where: { key: "world" },
        include: { rates: true },
      });
      expect([tax.isDefault, tax.countryCodes, tax.rates.map((rate) => rate.components)]).toEqual([
        true,
        [],
        [[{ key: "tax", label: "VAT 22%", percent: 22 }]],
      ]);
    } finally {
      expect((await removeRecipe("shop")).complete).toBe(true);
    }
  }, 60_000);

  it("with commerce disabled, plans blocked and refuses to write (AC4)", async () => {
    const plan = await planRecipe(shop(), { modules: ["content"] });
    expect(new Set(plan.steps.map((step) => step.outcome))).toEqual(new Set(["blocked"]));
    expect(plan.refusals[0]).toBe(
      "shop#field-brand: the recipe requires commerce, which is disabled",
    );
    expect(plan.refusals).toHaveLength(plan.steps.length);
  });

  it("changes nothing when applied a second time (AC5)", async () => {
    await expectIdempotent(prisma, shop(), { modules: "all" });
    expect((await removeRecipe("shop")).complete).toBe(true);
  }, 60_000);

  it("applied then removed, leaves the rows as it found them (AC6)", async () => {
    await expectRemovedWithoutTrace(prisma, shop(), { modules: "all" }, FACTS_STATED);
  }, 60_000);

  it("sells its featured product for the money the seed always did: EUR, 22 % inclusive, the EU free (AC2)", async () => {
    // Last in this block: selling the piece reserves it, which is an edit the
    // recipe did not make, so the shop stays on this instance.
    await applyRecipe(shop(), { modules: "all" });
    // The figures the seed's structure test pinned before M69 and after it
    // (it retired with the seed in M71 T71.11; this case carries them now).
    expect(
      await checkoutFeatured({
        address1: "Beispielstraße 1",
        city: "Berlin",
        zip: "10115",
        countryCode: "DE",
      }),
    ).toEqual({
      subtotalCents: 320_000,
      shippingCents: 0,
      netCents: 262_295,
      vatCents: 57_705,
      totalCents: 320_000,
      currency: "EUR",
    });
  }, 120_000);
});

describe("the shop recipe, for an Iranian shop (M71 T71.9 AC3)", () => {
  beforeAll(async () => {
    // The base currency is the install's choice, made once, at bootstrap: the
    // recipe names no currency at all.
    await install({ baseCurrency: "IRR" });
  }, 120_000);

  it("charges 10 % and the home zone's rate, in the base currency bootstrap chose", async () => {
    const report = await applyRecipe(shop(), {
      modules: "all",
      inputs: { country: "IR", vatRate: 10, freeShippingRegion: "none" },
    });
    // The EU zone is skipped by its condition, and says why.
    expect(
      report.steps.filter((step) => step.outcome === "skipped").map((step) => step.key),
    ).toEqual(["zone-european-union"]);
    const zones = await prisma.shippingZone.findMany({ include: { rates: true } });
    expect(zones.map((zone) => [zone.name, zone.countryCodes, zone.rates[0]!.amountMinor])).toEqual(
      [["Home country", ["IR"], 500]],
    );

    const order = await checkoutFeatured({
      address1: "No. 1, Example Street",
      city: "Tehran",
      zip: "1111111111",
      countryCode: "IR",
    });
    expect(order.currency).toBe("IRR");
    expect(order.subtotalCents).toBe(320_000);
    expect(order.shippingCents).toBe(500);
    expect(order.totalCents).toBe(320_500);
    // 10 % inclusive, of the goods and the delivery alike.
    expect(order.vatCents).toBe(Math.round((320_500 * 10) / 110));
    expect(order.netCents + order.vatCents).toBe(order.totalCents);
  }, 120_000);
});
