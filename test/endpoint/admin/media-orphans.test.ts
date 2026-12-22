import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  mediaRegenerationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { mediaPath } = await import("../../../src/lib/storage/keys.js");

/**
 * Assets nothing references (M56 T56.4, #212).
 *
 * The report's whole difficulty is the FALSE POSITIVE. `Attachment` is one of
 * six inbound references, and a report built on it alone calls every menu icon
 * in the instance dead weight — so there is one case per reference kind, and
 * they are the cases that matter.
 */

describe("GET /admin/media/orphans", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const OLD = () => new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);

  let assetSequence = 0;
  const makeAsset = (overrides: Record<string, unknown> = {}) => {
    assetSequence += 1;
    return prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: `media/orphan-${assetSequence}-${Math.random()}.png`,
        mimeType: "image/png",
        sizeBytes: 1_024,
        originalName: `photo-${assetSequence}.png`,
        checksum: `sum-${assetSequence}-${Math.random()}`,
        createdAt: OLD(),
        ...overrides,
      },
    });
  };

  const get = (cookie?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/admin/media/orphans${query}`,
      headers: cookie ? { cookie } : {},
    });

  const idsIn = async (cookie: string) =>
    (await get(cookie)).json().assets.map((asset: { id: string }) => asset.id);

  // ---------------------------------------------------------------------------
  // 🔒 The gate.
  // ---------------------------------------------------------------------------

  it("refuses a guest and a customer", async () => {
    expect((await get()).statusCode).toBe(401);
    const user = await asUser(app);
    expect((await get(user.cookie)).statusCode).toBe(403);
  });

  it("refuses an operator without `media:manage`", async () => {
    const operator = await asAdminWithout(app, "media:manage");
    expectError(await get(operator.cookie), 403);
  });

  // ---------------------------------------------------------------------------
  // The false positive, once per reference kind. This is the task.
  // ---------------------------------------------------------------------------

  it("reports an asset nothing references at all", async () => {
    const orphan = await makeAsset();
    const admin = await asAdmin(app, ["media:manage"]);

    const body = (await get(admin.cookie)).json();

    expect(body.assets.map((asset: { id: string }) => asset.id)).toEqual([orphan.id]);
    expect(body.total).toBe(1);
    expect(body.totalBytes).toBe(1_024);
    expect(body.byKind).toEqual({ IMAGE: 1 });
  });

  it("🔴 DOES report an asset whose only inbound link is its own upload grant (M60 T60.2)", async () => {
    // The distinction `ASSET_PROVENANCE_RELATIONS` exists for, asserted as
    // BEHAVIOUR rather than as a list. A grant records how the asset came to
    // exist; it says nothing about whether anybody uses it, and its own row is
    // purged ninety days later. Treating it as a reference — which is what
    // adding it to `ASSET_REFERENCE_RELATIONS` would do — makes this report
    // permanently blind to every asset the direct-upload path creates, and the
    // schema guard in `asset-references.test.ts` stays green throughout.
    const asset = await makeAsset();
    const policy = await prisma.uploadPolicy.findFirstOrThrow({ where: { key: "default" } });
    await prisma.uploadGrant.create({
      data: {
        organizationId: asset.organizationId,
        uploadPolicyId: policy.id,
        storageKey: `uploads/${asset.id}.png`,
        originalName: "upload.png",
        declaredMimeType: "image/png",
        declaredSizeBytes: 1_024,
        status: "CONFIRMED",
        confirmedAt: OLD(),
        expiresAt: OLD(),
        assetId: asset.id,
      },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([asset.id]);
  });

  it("does NOT report an asset referenced only by an Attachment", async () => {
    const asset = await makeAsset();
    await prisma.attachment.create({
      data: {
        assetId: asset.id,
        ownerType: "entry",
        ownerId: "entry_1",
        group: "gallery",
        sortOrder: 0,
      },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([]);
  });

  it("does NOT report an asset referenced only by a menu item's icon", async () => {
    const asset = await makeAsset();
    const menu = await prisma.menu.create({
      data: { slug: `main-${Date.now()}-${Math.random()}`, name: "Main" },
    });
    await prisma.menuItem.create({
      data: { menuId: menu.id, label: "Home", sortOrder: 0, iconAssetId: asset.id },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    // The case that makes the point: a menu icon has no Attachment row at all,
    // so a report built on the attachment join alone calls every icon in the
    // instance dead weight.
    expect(await idsIn(admin.cookie)).toEqual([]);
  });

  it("does NOT report an asset referenced only by a taxonomy term's image", async () => {
    const asset = await makeAsset();
    const vocabulary = await prisma.taxonomy.create({
      data: { key: `topics-${Date.now()}`, name: "Topics" },
    });
    await prisma.term.create({
      data: {
        taxonomyId: vocabulary.id,
        slug: `t-${Date.now()}`,
        name: "Travel",
        imageAssetId: asset.id,
      },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([]);
  });

  it("does NOT report an asset referenced only from a content entry's JSON", async () => {
    const asset = await makeAsset();
    const type = await prisma.contentType.create({
      data: { key: `article-${Date.now()}`, name: "Article", kind: "COLLECTION" },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `piece-${Date.now()}`,
        title: "A piece",
        data: { hero: { assetId: asset.id } },
      },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    // The SEVENTH reference, and not a foreign key at all. It is the rule the
    // delete guard already reads, and the report reads the same one — a report
    // that called this an orphan would disagree with the code that refuses to
    // delete it.
    expect(await idsIn(admin.cookie)).toEqual([]);
  });

  it("#155: an image used only inside a rich-text body is not reported, and its delete is refused", async () => {
    const asset = await makeAsset();
    const type = await prisma.contentType.create({
      data: { key: `article-rt-${Date.now()}`, name: "Article", kind: "COLLECTION" },
    });
    // What the editor stores: the URL the editor upload returned, not the id.
    // That URL is built by `mediaPath(asset.id, "webp")`, so it carries the id.
    const url = `https://example.test${mediaPath(asset.id, "webp")}`;
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: `rt-${Date.now()}`,
        title: "A piece",
        data: { body: `<p>Text</p><img src="${url}" alt="x">` },
      },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([]);
    const refused = await app.inject({
      method: "DELETE",
      url: `/admin/media/${asset.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(refused.statusCode).toBe(409);
    expect(await prisma.asset.count({ where: { id: asset.id } })).toBe(1);
  });

  it("does NOT report an asset referenced only by a public profile's avatar", async () => {
    const asset = await makeAsset();
    const user = await asUser(app);
    await prisma.publicProfile.create({
      data: { userId: user.id, handle: `handle-${Date.now()}`, avatarAssetId: asset.id },
    });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // The grace period.
  // ---------------------------------------------------------------------------

  it("does NOT report an asset created inside the grace period", async () => {
    await makeAsset({ createdAt: new Date() });
    const admin = await asAdmin(app, ["media:manage"]);

    const body = (await get(admin.cookie)).json();

    // An upload whose form is still open is not dead weight.
    expect(body.assets).toEqual([]);
    expect(body.graceDays).toBe(7);
  });

  it("moves with the configured grace period", async () => {
    const asset = await makeAsset({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) });
    const admin = await asAdmin(app, ["media:manage"]);

    expect(await idsIn(admin.cookie)).toEqual([]);

    await prisma.setting.create({
      data: {
        key: "orphan_asset_grace_days",
        group: "media",
        label: "Orphan asset grace period (days)",
        type: "NUMBER",
        value: 1,
      },
    });

    const body = (await get(admin.cookie)).json();
    expect(body.graceDays).toBe(1);
    expect(body.assets.map((entry: { id: string }) => entry.id)).toEqual([asset.id]);
  });

  // ---------------------------------------------------------------------------
  // What it says, and what it does not carry.
  // ---------------------------------------------------------------------------

  it("says WHICH orphan it means", async () => {
    const admin = await asAdmin(app, ["media:manage"]);

    const body = (await get(admin.cookie)).json();

    expect(body.definition).toContain("Asset rows");
    // The other meaning, named and excluded: a bucket listing would report the
    // transfer engine's export files, which deliberately have no asset row.
    expect(body.definition).toContain("export");
    expect(body.contentScanComplete).toBe(true);
  });

  it("🔒 carries no storage key and no URL", async () => {
    const asset = await makeAsset({ storageKey: "media/secret-object-key.png", isPrivate: true });
    const admin = await asAdmin(app, ["media:manage"]);

    const response = await get(admin.cookie);

    // On the bytes: a report that counts private files must not become a way to
    // fetch them.
    expect(response.body).not.toContain("secret-object-key");
    expect(response.json().assets[0].id).toBe(asset.id);
  });

  it("is a report and offers no way to act on it", async () => {
    const asset = await makeAsset();
    const admin = await asAdmin(app, ["media:manage"]);

    // `DELETE` and `PATCH` read `orphans` as an asset's id, so the PATCH is a
    // valid one: what is asked is whether there is anything here to act on.
    for (const method of ["POST", "DELETE", "PATCH"] as const) {
      const response = await app.inject({
        method,
        url: "/admin/media/orphans",
        headers: { cookie: admin.cookie },
        ...(method === "PATCH" ? { payload: { folder: "kept" } } : {}),
      });
      expect([404, 405]).toContain(response.statusCode);
    }
    // And nothing removed it as a side effect of reading.
    expect(await prisma.asset.findUnique({ where: { id: asset.id } })).not.toBeNull();
  });

  it("pages, and an empty result is a 200 with correct metadata", async () => {
    const admin = await asAdmin(app, ["media:manage"]);

    const empty = (await get(admin.cookie)).json();
    expect(empty.assets).toEqual([]);
    expect([empty.total, empty.page, empty.pageSize]).toEqual([0, 1, 20]);

    await makeAsset();
    await makeAsset();
    const paged = (await get(admin.cookie, "?page=2&pageSize=1")).json();
    expect(paged.total).toBe(2);
    expect(paged.assets).toHaveLength(1);
  });
});
