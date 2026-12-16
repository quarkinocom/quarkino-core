import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

// One scenario deletes an asset an option value shows, so the storage driver is
// faked, both accessors, for the reason `menus-and-items.test.ts` gives: the
// route reaches `storageForTarget(null)`, which a mock of one binding misses.
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fake = {
    put: async ({ key }: { key?: string }) => key ?? "media/x",
    putStream: async ({ key }: { key: string }) => key,
    getObject: async () => {
      const error = new Error("NoSuchKey");
      error.name = "NoSuchKey";
      throw error;
    },
    delete: async () => undefined,
    publicUrl: (key: string) => `https://bucket.test/${key}`,
    headObject: async () => null,
    createUploadGrant: () =>
      Promise.reject(new Error("createUploadGrant is not part of this path")),
  };
  return { ...actual, getMediaStorage: () => fake, storageForTarget: () => fake };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");
const { expectError, expectFieldValidationError } = await import("../../helpers/contract.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID: INSTANCE } =
  await import("../../../src/services/organization/constants.js");

/**
 * The images of one value of a product's option (#1347, IDEA-79.2).
 *
 * "colour = black" carries photographs, and every black variant shows them: the
 * owner approved them on the option value, not on each variant. What is held
 * here is the operator's half (set, order, remove), the refusals, and that an
 * image in use is one the media library will not delete unremarked, nor leave
 * behind as an id pointing at nothing when the deletion is forced. The
 * storefront's half is `test/endpoint/public/product-variants.test.ts`.
 */

let app: FastifyInstance;
let productTypeId: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  productTypeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    })
  ).id;
  const fields: [string, string[], boolean][] = [
    ["size", ["s", "m", "l"], true],
    ["colour", ["black", "white"], true],
    // A select a variant may NOT vary by: no images for it either.
    ["material", ["cotton", "linen"], false],
  ];
  for (const [sortOrder, [key, values, variantOption]] of fields.entries()) {
    const field = await prisma.contentFieldDefinition.create({
      data: {
        key,
        label: key,
        type: "SELECT",
        config: { options: values.map((value) => ({ value })), variantOption },
      },
    });
    await prisma.contentTypeField.create({
      data: { contentTypeId: productTypeId, fieldId: field.id, sortOrder },
    });
  }
});

const operator = () => asAdminWithCapability(app, ["settings:manage"]);

async function product() {
  seq += 1;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: productTypeId,
      title: `Shirt ${seq}`,
      slug: `shirt-${seq}`,
      locale: "en",
      status: "PUBLISHED",
      data: { availability: "in_stock", price_cents: 1000, reference: `SHIRT-${seq}` },
    },
  });
  return { entryId: entry.id, group: entry.translationGroupId };
}

const url = (entryId: string) => `/admin/inventory/products/${entryId}/option-images`;
const put = (entryId: string, payload: Record<string, unknown>, cookie: string) =>
  app.inject({ method: "PUT", url: url(entryId), headers: { cookie }, payload });
const list = (entryId: string, cookie: string) =>
  app.inject({ method: "GET", url: url(entryId), headers: { cookie } });

interface View {
  option: string;
  value: string;
  images: { id: string; kind: string; url: string }[];
}
/** A 422 naming `field`, under the refusal's own key. */
function refusedWith(res: Awaited<ReturnType<typeof list>>, field: string, key: string) {
  expect(expectFieldValidationError(res, field).key).toBe(key);
}
const idsOf = (views: View[]) =>
  views.map((view) => [view.option, view.value, view.images.map((image) => image.id)]);

describe("PUT /admin/inventory/products/{entryId}/option-images", () => {
  it("S1 200 — a value's images, in the order given, answered and listed; audited with both lists", async () => {
    const { entryId } = await product();
    const { cookie, user } = await operator();
    const [a, b, c] = [
      await anAssetIn(INSTANCE),
      await anAssetIn(INSTANCE),
      await anAssetIn(INSTANCE),
    ];

    const res = await put(entryId, { option: "colour", value: "black", assetIds: [b, a] }, cookie);
    expect(res.statusCode, res.body).toBe(200);
    expect(idsOf(res.json().optionImages)).toEqual([["colour", "black", [b, a]]]);
    const image = (res.json().optionImages as View[])[0]!.images[0]!;
    expect(image).toMatchObject({ id: b, kind: "IMAGE" });
    expect(image.url).toContain(`/media/${b}`);

    // A second value, of the other option: listed by option, then value.
    await put(entryId, { option: "size", value: "m", assetIds: [c] }, cookie);
    const listed = await list(entryId, cookie);
    expect(listed.statusCode).toBe(200);
    expect(idsOf(listed.json().optionImages)).toEqual([
      ["colour", "black", [b, a]],
      ["size", "m", [c]],
    ]);

    // The images are attachments of the value's row: the media register.
    const row = await prisma.productOptionMedia.findFirstOrThrow({
      where: { optionKey: "colour", value: "black" },
    });
    expect(
      (
        await prisma.attachment.findMany({
          where: { ownerType: "product_option_media", ownerId: row.id, group: "image" },
          orderBy: { sortOrder: "asc" },
        })
      ).map((attachment) => attachment.assetId),
    ).toEqual([b, a]);

    const [audit] = await prisma.auditLog.findMany({
      where: { action: "product_option_media.write" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit).toMatchObject({
      actorId: user.id,
      targetType: "product_option_media",
      targetId: row.id,
      metadata: { entryId, option: "colour", value: "black", before: [], after: [b, a] },
    });
  });

  it("S2 200 — reordered, replaced, and removed with an empty list; the row stays, empty", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const [a, b, c] = [
      await anAssetIn(INSTANCE),
      await anAssetIn(INSTANCE),
      await anAssetIn(INSTANCE),
    ];
    const black = (assetIds: string[]) =>
      put(entryId, { option: "colour", value: "black", assetIds }, cookie);

    await black([a, b]);
    expect(idsOf((await black([b, a])).json().optionImages)).toEqual([["colour", "black", [b, a]]]);
    expect(idsOf((await black([c, a])).json().optionImages)).toEqual([["colour", "black", [c, a]]]);

    const removed = await black([]);
    expect(removed.statusCode).toBe(200);
    expect(removed.json().optionImages).toEqual([]);
    expect(await prisma.attachment.count({ where: { ownerType: "product_option_media" } })).toBe(0);
    expect(await prisma.productOptionMedia.count()).toBe(1);

    const [, , , last] = await prisma.auditLog.findMany({
      where: { action: "product_option_media.write" },
      orderBy: { createdAt: "asc" },
    });
    expect(last!.metadata).toMatchObject({ before: [c, a], after: [] });
  });

  it("S3 200 — every translation of the product is the same product, and a value no variant has yet is allowed", async () => {
    const { entryId, group } = await product();
    const sister = await prisma.entry.create({
      data: {
        contentTypeId: productTypeId,
        title: "پیراهن",
        slug: `shirt-fa-${seq}`,
        locale: "fa",
        status: "PUBLISHED",
        translationGroupId: group,
        data: { availability: "in_stock", price_cents: 1000 },
      },
    });
    const { cookie } = await operator();
    const a = await anAssetIn(INSTANCE);

    // No variant at all yet: the photographs can be ready before it is.
    expect(
      (await put(entryId, { option: "colour", value: "white", assetIds: [a] }, cookie)).statusCode,
    ).toBe(200);
    expect(idsOf((await list(sister.id, cookie)).json().optionImages)).toEqual([
      ["colour", "white", [a]],
    ]);
  });

  it("S4 422 — an option a variant may not vary by, an undeclared one, and a value outside the list", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const a = await anAssetIn(INSTANCE);

    refusedWith(
      await put(entryId, { option: "material", value: "linen", assetIds: [a] }, cookie),
      "option",
      "inventory.option_not_declared",
    );
    refusedWith(
      await put(entryId, { option: "sleeve", value: "long", assetIds: [a] }, cookie),
      "option",
      "inventory.option_not_declared",
    );
    const outside = await put(entryId, { option: "colour", value: "red", assetIds: [a] }, cookie);
    expectFieldValidationError(outside, "colour");
    expect(Object.keys(outside.json().error.details.fields)).toEqual(["colour"]);
    expect(await prisma.productOptionMedia.count()).toBe(0);
  });

  it("S5 422 — an asset that is not a public image of the product's organisation; nothing is written", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const good = await anAssetIn(INSTANCE);
    const document = await anAssetIn(INSTANCE, "RAW");
    const hidden = await anAssetIn(INSTANCE);
    await prisma.asset.update({ where: { id: hidden }, data: { isPrivate: true } });
    const other = await prisma.organization.create({
      data: { key: `elsewhere-${seq}`, name: "Another tenant" },
    });
    const theirs = await anAssetIn(other.id);

    await put(entryId, { option: "colour", value: "black", assetIds: [good] }, cookie);
    for (const refused of [document, hidden, theirs, "no-such-asset"]) {
      const res = await put(
        entryId,
        { option: "colour", value: "black", assetIds: [good, refused] },
        cookie,
      );
      refusedWith(res, "assetIds", "inventory.option_image_invalid");
    }
    // The value keeps the images it had.
    expect(idsOf((await list(entryId, cookie)).json().optionImages)).toEqual([
      ["colour", "black", [good]],
    ]);
  });

  it("S6 400 — a body without its parts, an id twice, and more than twenty images", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const a = await anAssetIn(INSTANCE);

    expectError(await put(entryId, { option: "colour", value: "black" }, cookie), 400);
    expectError(await put(entryId, { value: "black", assetIds: [a] }, cookie), 400);
    expectError(
      await put(entryId, { option: "colour", value: "black", assetIds: [a, a] }, cookie),
      400,
    );
    const many = Array.from({ length: 21 }, (_, index) => `asset-${index}`);
    expectError(
      await put(entryId, { option: "colour", value: "black", assetIds: many }, cookie),
      400,
    );
    expectError(
      await put(entryId, { option: "colour", value: "black", assetIds: [a], extra: 1 }, cookie),
      400,
    );
  });

  it("S7 404, 401, 403 — not a product, no session, no permission; a viewer reads and does not write", async () => {
    const { entryId } = await product();
    const article = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION" },
    });
    const post = await prisma.entry.create({
      data: { contentTypeId: article.id, title: "Post", slug: "post", locale: "en", data: {} },
    });
    const { cookie } = await operator();
    const a = await anAssetIn(INSTANCE);
    const body = { option: "colour", value: "black", assetIds: [a] };

    expectError(await put(post.id, body, cookie), 404, "NOT_FOUND");
    expectError(await put("no-such-entry", body, cookie), 404, "NOT_FOUND");
    expectError(await list(post.id, cookie), 404, "NOT_FOUND");
    expectError(await app.inject({ method: "PUT", url: url(entryId), payload: body }), 401);
    expectError(await app.inject({ method: "GET", url: url(entryId) }), 401);
    const without = await asAdminWithout(app, "settings:manage");
    expectError(await put(entryId, body, without.cookie), 403);
    expect(await prisma.productOptionMedia.count()).toBe(0);
  });

  it("S9 🔒 404 — an operator of another organisation reads and writes nothing", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const a = await anAssetIn(INSTANCE);
    await put(entryId, { option: "colour", value: "black", assetIds: [a] }, cookie);
    const other = await prisma.organization.create({
      data: { key: `other-${seq}`, name: "Another tenant" },
    });
    const outsider = await asOperatorIn(app, other, ["settings:manage"]);
    const theirs = await anAssetIn(other.id);

    expectError(
      await app.inject({ method: "GET", url: url(entryId), headers: outsider.headers }),
      404,
      "NOT_FOUND",
    );
    expectError(
      await app.inject({
        method: "PUT",
        url: url(entryId),
        headers: outsider.headers,
        payload: { option: "colour", value: "black", assetIds: [theirs] },
      }),
      404,
      "NOT_FOUND",
    );
    expect(idsOf((await list(entryId, cookie)).json().optionImages)).toEqual([
      ["colour", "black", [a]],
    ]);
  });
});

describe("DELETE /admin/media/{id} — an image an option value shows", () => {
  it("D1 409 — refused while a value shows it, named among its usages; forced, it leaves no reference behind", async () => {
    const { entryId } = await product();
    const { cookie } = await operator();
    const admin = (await asAdmin(app)).cookie;
    const [a, b] = [await anAssetIn(INSTANCE), await anAssetIn(INSTANCE)];
    await put(entryId, { option: "colour", value: "black", assetIds: [a, b] }, cookie);
    const row = await prisma.productOptionMedia.findFirstOrThrow();

    const usages = await app.inject({
      method: "GET",
      url: `/admin/media/${a}/usages`,
      headers: { cookie: admin },
    });
    expect(usages.statusCode).toBe(200);
    expect(JSON.stringify(usages.json())).toContain(row.id);
    expect(JSON.stringify(usages.json())).toContain("product_option_media");

    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/media/${a}`,
      headers: { cookie: admin },
    });
    expectError(refused, 409, "CONFLICT");
    expect(await prisma.asset.count({ where: { id: a } })).toBe(1);

    const forced = await app.inject({
      method: "DELETE",
      url: `/admin/media/${a}?force=true`,
      headers: { cookie: admin },
    });
    expect(forced.statusCode, forced.body).toBe(204);
    expect(await prisma.attachment.count({ where: { assetId: a } })).toBe(0);
    expect(idsOf((await list(entryId, cookie)).json().optionImages)).toEqual([
      ["colour", "black", [b]],
    ]);

    // Removed here, the other image is free to delete without force.
    await put(entryId, { option: "colour", value: "black", assetIds: [] }, cookie);
    const freed = await app.inject({
      method: "DELETE",
      url: `/admin/media/${b}`,
      headers: { cookie: admin },
    });
    expect(freed.statusCode, freed.body).toBe(204);
  });
});
