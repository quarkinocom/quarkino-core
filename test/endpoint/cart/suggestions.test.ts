import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectValidationError } from "../../helpers/contract.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { seedShop, setFeature, makeProduct, productType, openGuestCart, addLine } =
  await import("./_fixtures.js");
const { generateStorefrontKey } =
  await import("../../../src/services/organization/storefront-key.service.js");

/**
 * What a basket suggests (`GET /cart/suggestions`).
 *
 * 🔴 The property the tests are built round is the SHOP: the pairs and the
 * shared collections cross organisations in the data, and a basket on one
 * shop's storefront must never be offered another shop's product. Then the
 * order (saved together first, then most shared), and what is never offered:
 * what is already in the basket or saved, a sold piece.
 */
describe("GET /cart/suggestions — products to offer beside the basket", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await setFeature("cart", true);
    await seedShop();
  });

  const suggestions = (cookie: string, query = "", headers: Record<string, string> = {}) =>
    app.inject({
      method: "GET",
      url: `/cart/suggestions${query}`,
      headers: { cookie, ...headers },
    });
  const idsOf = (res: { json: () => unknown }) =>
    (res.json() as { suggestions: { id: string }[] }).suggestions.map((card) => card.id);

  /** A collection entry, and products pointing at it as a reference field would. */
  async function collection(slug: string, organizationId?: string): Promise<string> {
    const type = await prisma.contentType.upsert({
      where: { key: "collection" },
      update: {},
      create: { key: "collection", name: "Collection", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        status: "PUBLISHED",
        data: {},
        ...(organizationId ? { organizationId } : {}),
      },
    });
    return entry.id;
  }
  const inCollection = (productIds: string[], collectionId: string) =>
    prisma.entryReference.createMany({
      data: productIds.map((fromEntryId) => ({
        fromEntryId,
        toEntryId: collectionId,
        fieldKey: "collection",
      })),
    });

  it("S1 200 — products sharing the basket's collections, most shared first, never the basket's own", async () => {
    const lamp = await makeProduct("lamp", 10_000);
    const shade = await makeProduct("shade", 2_000);
    const bulb = await makeProduct("bulb", 500);
    const rug = await makeProduct("rug", 9_000);
    const lighting = await collection("lighting");
    const brand = await collection("brand-a");
    await inCollection([lamp.id, shade.id, bulb.id], lighting);
    await inCollection([lamp.id, bulb.id], brand);

    const cookie = await openGuestCart(app);
    await addLine(app, cookie, lamp.id);
    const res = await suggestions(cookie);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    // The bulb shares two (the collection and the brand), the shade one; the rug none.
    expect(idsOf(res)).toEqual([bulb.id, shade.id]);
    // They are the product list's cards, priced.
    expect(
      (res.json() as { suggestions: { price: unknown }[] }).suggestions[0]?.price,
    ).toMatchObject({ amountMinor: 500 });
    void rug;
  });

  it("S2 200 — products saved together with the basket's come first", async () => {
    const lamp = await makeProduct("lamp", 10_000);
    const shade = await makeProduct("shade", 2_000);
    const vase = await makeProduct("vase", 4_000);
    const lighting = await collection("lighting");
    await inCollection([lamp.id, shade.id], lighting);
    await prisma.entryRelatedEntry.create({
      data: { entryId: lamp.id, relatedId: vase.id, support: 6 },
    });

    const cookie = await openGuestCart(app);
    await addLine(app, cookie, lamp.id);
    expect(idsOf(await suggestions(cookie))).toEqual([vase.id, shade.id]);
  });

  it("S3 200 — 🔴 never another shop's product, by a pair or by a shared collection; each shop gets its own", async () => {
    const other = await prisma.organization.create({ data: { key: "other-shop", name: "Other" } });
    const key = generateStorefrontKey();
    await prisma.storefrontKey.create({ data: { organizationId: other.id, key, label: "other" } });

    const lamp = await makeProduct("lamp", 10_000);
    const shade = await makeProduct("shade", 2_000);
    const type = await productType();
    const theirs = await prisma.entry.create({
      data: {
        contentTypeId: type,
        title: "their-shade",
        slug: "their-shade",
        status: "PUBLISHED",
        organizationId: other.id,
        data: { price_cents: 1_000, availability: "in_stock" },
      },
    });
    const theirLamp = await prisma.entry.create({
      data: {
        contentTypeId: type,
        title: "their-lamp",
        slug: "their-lamp",
        status: "PUBLISHED",
        organizationId: other.id,
        data: { price_cents: 9_000, availability: "in_stock" },
      },
    });
    const lighting = await collection("lighting");
    await inCollection([lamp.id, shade.id, theirs.id, theirLamp.id], lighting);
    await prisma.entryRelatedEntry.create({
      data: { entryId: lamp.id, relatedId: theirs.id, support: 9 },
    });

    const cookie = await openGuestCart(app);
    await addLine(app, cookie, lamp.id);
    const ours = await suggestions(cookie);
    expect(idsOf(ours)).toEqual([shade.id]);
    expect(ours.body).not.toContain(theirs.id);
    expect(ours.body).not.toContain(theirLamp.id);

    // The other shop's basket, holding its lamp, is offered its own shade only.
    const start = await app.inject({
      method: "GET",
      url: "/cart",
      headers: { "x-storefront-key": key },
    });
    const theirCookie = start.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    // Its lamp written on that basket's row: what is in it is the premise here,
    // and how it got there is `POST /cart/lines`'s own suite.
    const theirCart = await prisma.cart.findFirstOrThrow({ where: { organizationId: other.id } });
    await prisma.cartLine.create({
      data: { cartId: theirCart.id, productEntryId: theirLamp.id, unitPriceCents: 9_000 },
    });
    const theirSuggestions = await suggestions(theirCookie, "", { "x-storefront-key": key });
    expect(idsOf(theirSuggestions)).toEqual([theirs.id]);
  });

  it("S4 200 — nothing saved for later, nothing sold, is offered", async () => {
    const lamp = await makeProduct("lamp", 10_000);
    const shade = await makeProduct("shade", 2_000);
    const bulb = await makeProduct("bulb", 500, "sold");
    const stand = await makeProduct("stand", 3_000);
    const lighting = await collection("lighting");
    await inCollection([lamp.id, shade.id, bulb.id, stand.id], lighting);

    const cookie = await openGuestCart(app);
    await addLine(app, cookie, lamp.id);
    await addLine(app, cookie, shade.id);
    await app.inject({
      method: "PATCH",
      url: `/cart/lines/${shade.id}`,
      headers: { cookie },
      payload: { saved: true },
    });
    expect(idsOf(await suggestions(cookie))).toEqual([stand.id]);
  });

  it("S5 200 — an empty basket, or one with nothing related, is an empty row, never a substitute", async () => {
    const lamp = await makeProduct("lamp", 10_000);
    await makeProduct("rug", 9_000);
    const cookie = await openGuestCart(app);
    expect(idsOf(await suggestions(cookie))).toEqual([]);
    await addLine(app, cookie, lamp.id);
    expect(idsOf(await suggestions(cookie))).toEqual([]);
  });

  it("S6 200/400 — `limit` bounds the row; past 20, or not a number, is refused", async () => {
    const lamp = await makeProduct("lamp", 10_000);
    const lighting = await collection("lighting");
    const others = [];
    for (const slug of ["a", "b", "c"]) others.push((await makeProduct(`p-${slug}`, 1_000)).id);
    await inCollection([lamp.id, ...others], lighting);
    const cookie = await openGuestCart(app);
    await addLine(app, cookie, lamp.id);
    expect(idsOf(await suggestions(cookie, "?limit=2"))).toHaveLength(2);
    expectValidationError(await suggestions(cookie, "?limit=21"), "limit");
    expectValidationError(await suggestions(cookie, "?limit=x"), "limit");
  });
});
