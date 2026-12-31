import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ImageVariant } from "../../../src/services/media/image-pipeline.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { aPictureIn, pictureAnswer } = await import("../../helpers/assets.js");
const { countQueries } = await import("../../helpers/count-queries.js");
const { writeEntityTranslation } = await import("../../../src/services/i18n/translation-store.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const cartFx = await import("./_fixtures.js");

interface Line {
  productId: string;
  image: { url: string; alt?: string } | null;
  path: string;
  maxPerOrder: number | null;
  variant?: {
    productUnitId: string;
    options: { key: string; label: string; value: string; valueLabel: string }[];
  };
}
type Res = { statusCode: number; body: string; json: () => unknown };
const cartOf = (res: Res) => (res.json() as { cart: { lines: Line[]; saved: Line[] } }).cart;

/**
 * What a basket page shows of a line beside its money: the picture the
 * product's card has, the product's address, and the chosen options in words.
 * It had none of them, so a shop front read every product again to draw a basket.
 */
describe("GET /cart/ — a line's picture, address and option words", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    await cartFx.setFeature("cart", true);
    await cartFx.setFeature("catalog", true);
    await cartFx.seedShop();
  });

  const read = (cookie: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "GET", url: "/cart/", headers: { cookie, ...headers } });

  async function withPicture(id: string, alt?: string): Promise<string> {
    const assetId = await aPictureIn(ROOT_ORGANIZATION_ID);
    const { data } = await prisma.entry.findUniqueOrThrow({ where: { id } });
    await prisma.entry.update({
      where: { id },
      data: {
        data: { ...(data as object), featured_image: { assetId, ...(alt ? { alt } : {}) } },
      },
    });
    return assetId;
  }

  async function sizeField() {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key: "size",
        label: "Size",
        type: "SELECT",
        config: {
          options: [{ value: "m", label: "Medium" }, { value: "l" }],
          variantOption: true,
        },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: type.id, fieldId: field.id },
    });
    for (const [name, value] of [
      ["label", "اندازه"],
      ["options", JSON.stringify({ m: "متوسط" })],
    ] as const) {
      await writeEntityTranslation({
        entityType: "contentField",
        entityId: field.id,
        field: name,
        locale: "fa",
        value,
      });
    }
  }

  async function sized(slug: string, size: string) {
    const product = await cartFx.makeProduct(slug, 1000);
    const { translationGroupId } = await prisma.entry.findUniqueOrThrow({
      where: { id: product.id },
    });
    const piece = await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } });
    const unit = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId,
        optionValues: { size },
        optionSignature: `size=${size}`,
        isImplicit: false,
        unitOfMeasureId: piece.id,
      },
    });
    return { productId: product.id, unitId: unit.id };
  }
  const add = (cookie: string, productId: string, productUnitId?: string) =>
    app.inject({
      method: "POST",
      url: "/cart/lines",
      headers: { cookie },
      payload: { productId, ...(productUnitId ? { productUnitId } : {}) },
    });

  it("200 — a line has its card's picture, by the card's own rule, and null where the card has none", async () => {
    const pictured = await cartFx.makeProduct("lamp", 1000);
    const bare = await cartFx.makeProduct("vase", 1000);
    const legacy = await cartFx.makeProduct("bowl", 1000);
    const assetId = await withPicture(pictured.id, "A lamp");
    await prisma.entry.update({
      where: { id: legacy.id },
      data: {
        data: {
          price_cents: 1000,
          availability: "in_stock",
          product_media: [{ image: { url: "https://cdn.example.com/bowl.jpg" } }],
        },
      },
    });
    const cookie = await cartFx.openGuestCart(app);
    for (const { id } of [pictured, bare, legacy]) await add(cookie, id);

    const lines = cartOf(await read(cookie)).lines;
    expect(lines.map((line) => line.image)).toEqual([
      { ...pictureAnswer(assetId), alt: "A lamp" },
      null,
      { url: "https://cdn.example.com/bowl.jpg" },
    ]);
    // The version the basket's own read computed is the one the file is served under.
    const { cutVersion } = await import("../../../src/services/media/picture-address.js");
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    const cut = (asset.variants as unknown as Record<string, ImageVariant>).card!;
    const card = (lines[0]!.image as unknown as { variants: { card: { url: string } } }).variants
      .card.url;
    expect(card).toContain(`-${cutVersion(asset, cut)}.webp`);
    const cards = (
      (await app.inject({ method: "GET", url: "/catalog/products" })).json() as {
        products: { id: string; image: unknown }[];
      }
    ).products;
    expect(new Map(cards.map((card) => [card.id, card.image]))).toEqual(
      new Map(lines.map((line) => [line.productId, line.image])),
    );
  });

  it("200 — `path` is the product's address: declared, else its type's pattern, else its slug", async () => {
    const plain = await cartFx.makeProduct("lamp", 1000);
    const declared = await cartFx.makeProduct("vase", 1000);
    await prisma.entry.update({
      where: { id: declared.id },
      data: { seo: { canonicalPath: "/special/vase" } },
    });
    const cookie = await cartFx.openGuestCart(app);
    for (const { id } of [plain, declared]) await add(cookie, id);
    expect(cartOf(await read(cookie)).lines.map((line) => line.path)).toEqual([
      "/lamp",
      "/special/vase",
    ]);

    await prisma.contentType.update({
      where: { key: "product" },
      data: { config: { pathPattern: "/shop/{slug}" } },
    });
    expect(cartOf(await read(cookie)).lines.map((line) => line.path)).toEqual([
      "/shop/lamp",
      "/special/vase",
    ]);
  });

  it("200 — 🔴 the options in the reader's words, on a write's answer and on a saved line too", async () => {
    await cartFx.productType();
    await sizeField();
    const m = await sized("shirt", "m");
    const l = await sized("coat", "l");
    const cookie = await cartFx.openGuestCart(app);
    const added = await add(cookie, m.productId, m.unitId);
    expect(added.statusCode, added.body).toBe(201);
    expect(cartOf(added).lines[0]!.variant!.options).toEqual([
      { key: "size", label: "Size", value: "m", valueLabel: "Medium" },
    ]);
    await add(cookie, l.productId, l.unitId);
    const saved = await app.inject({
      method: "PATCH",
      url: `/cart/lines/${l.unitId}`,
      headers: { cookie, "accept-language": "fa" },
      payload: { saved: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const cart = cartOf(saved);
    expect(cart.lines[0]!.variant!.options).toEqual([
      { key: "size", label: "اندازه", value: "m", valueLabel: "متوسط" },
    ]);
    // A value with no label of its own, and none in Persian, reads as itself.
    expect(cart.saved[0]).toMatchObject({
      image: null,
      path: "/coat",
      variant: { options: [{ key: "size", label: "اندازه", value: "l", valueLabel: "l" }] },
    });
  });

  it("200 — 🔴 the picture, the address and the cap cost one statement beside the money", async () => {
    const cookie = await cartFx.openGuestCart(app);
    for (const slug of ["lamp", "vase"]) {
      const { id } = await cartFx.makeProduct(slug, 1000);
      await withPicture(id);
      await add(cookie, id);
    }
    await read(cookie);
    const { displayCartLines } = await import("../../../src/services/cart/cart-line-display.js");
    const shown = cartOf(await read(cookie)).lines;
    let lines: unknown[] = [];
    const cost = await countQueries(async () => {
      lines = await displayCartLines(shown as never, "en", "");
    });
    expect(lines).toHaveLength(2);
    expect(cost).toBe(1);
  });

  it("200 — `maxPerOrder` is the unit's cap: a variant's, a plain product's own, and null for none", async () => {
    await cartFx.productType();
    await sizeField();
    const capped = await sized("shirt", "m");
    const plain = await cartFx.makeProduct("lamp", 1000);
    const free = await cartFx.makeProduct("vase", 1000);
    const cookie = await cartFx.openGuestCart(app);
    await add(cookie, capped.productId, capped.unitId);
    await add(cookie, plain.id);
    await add(cookie, free.id);
    await prisma.productUnit.update({ where: { id: capped.unitId }, data: { maxPerOrder: 3 } });
    const { translationGroupId } = await prisma.entry.findUniqueOrThrow({
      where: { id: plain.id },
    });
    await prisma.productUnit.updateMany({
      where: { translationGroupId },
      data: { maxPerOrder: 20 },
    });
    expect(cartOf(await read(cookie)).lines.map((line) => line.maxPerOrder)).toEqual([3, 20, null]);
  });

  it("200 — 🔴 six lines cost the statements one does", async () => {
    await cartFx.productType();
    await sizeField();
    const basket = async (prefix: string, count: number) => {
      const cookie = await cartFx.openGuestCart(app);
      for (let i = 0; i < count; i += 1) {
        const one = await sized(`${prefix}-${i}`, i % 2 ? "m" : "l");
        await withPicture(one.productId);
        expect((await add(cookie, one.productId, one.unitId)).statusCode).toBe(201);
      }
      return cookie;
    };
    const one = await basket("one", 1);
    const six = await basket("six", 6);
    await read(one);
    await read(six);
    const forOne = await countQueries(() => read(one));
    expect(forOne).toBeGreaterThan(0);
    expect(await countQueries(() => read(six))).toBe(forOne);
  });
});
