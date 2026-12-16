import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const menuCache = await import("../../src/lib/cache/menu-cache.js");
const pageCache = await import("../../src/lib/cache/content-page-cache.js");
const { getPublicMenu } = await import("../../src/services/menu/menu-read.service.js");
const { getContentPage } = await import("../../src/services/content/content-page.service.js");
const { deleteMedia } = await import("../../src/services/media/media.service.js");
const { setUgcPrivate } = await import("../../src/services/ugc/ugc-admin.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * What a write invalidates (#935, #958).
 *
 * Both issues are about a cached answer outliving the write that made it wrong,
 * so both assertions are **against the cache**, not against the database. A
 * test that reads the rows back would pass on the day the bug was filed: the
 * rows were always right — it was the copy in Redis that was a hour behind.
 *
 * The rule that makes the next one fail is
 * `test/endpoint/_meta/cache-invalidation-sites.test.ts`. These two are its
 * positive controls in behaviour rather than in text.
 */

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

const uid = () => Math.random().toString(36).slice(2, 10);

describe("#935 — deleting an asset drops the menu that rendered its icon", () => {
  it("the cached menu loses the icon URL, and the cache entry is gone at once", async () => {
    const asset = await prisma.asset.create({
      data: {
        kind: "IMAGE",
        storageKey: `media/${uid()}.webp`,
        mimeType: "image/webp",
        sizeBytes: 10,
        originalName: "icon.webp",
        checksum: uid(),
      },
    });
    const slug = `nav-${uid()}`;
    const menu = await prisma.menu.create({ data: { slug, name: "Nav" } });
    await prisma.menuItem.create({
      data: {
        menuId: menu.id,
        label: "Home",
        linkType: "INTERNAL",
        href: "/",
        iconAssetId: asset.id,
        sortOrder: 0,
      },
    });

    // Warm it, and prove the premise: the icon really is in the cached copy.
    // Without this the assertion after the delete is equally consistent with
    // "the bust worked" and "the icon was never rendered".
    const before = await getPublicMenu(slug, "https://shop.example");
    expect(JSON.stringify(before), "the icon was never in the menu at all").toContain(asset.id);
    expect(await menuCache.getCachedMenu(slug)).not.toBeNull();

    await deleteMedia(asset.id, { delete: async () => {} } as never, { force: true });

    // The cache entry itself, not a rebuilt read: a stale key that happens to
    // be rebuilt by the next request is not the property — the key was serving
    // the dead URL for up to an hour, which is the TTL and not a decision.
    expect(await menuCache.getCachedMenu(slug), "the menu key survived the delete").toBeNull();

    const after = await getPublicMenu(slug, "https://shop.example");
    expect(JSON.stringify(after)).not.toContain(asset.id);
  });
});

describe("#958 — hiding a review drops the page that counted it", () => {
  it("the cached aggregate no longer counts the hidden review", async () => {
    const type = await prisma.contentType.create({
      data: {
        key: `prod-${uid()}`,
        name: "Product",
        kind: "COLLECTION",
        config: { ugc: { enabled: true, displayActive: true, kinds: ["REVIEW"] } },
      },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "A bag",
        slug: `bag-${uid()}`,
        status: "PUBLISHED",
        data: {},
      },
    });
    const user = await prisma.user.create({
      data: {
        email: `${uid()}@example.test`,
        phone: `+39340${Math.floor(Math.random() * 9000000) + 1000000}`,
      },
    });
    const review = await prisma.ugcPost.create({
      data: {
        kind: "REVIEW",
        entryId: entry.id,
        userId: user.id,
        bodySource: "Good",
        bodyHtml: "<p>Good</p>",
        status: "APPROVED",
        rating: 5,
      },
    });

    // Warm it, and prove the premise: the review really is in the aggregate.
    const before = await getContentPage(type.key, entry.slug, {});
    expect(before.ugc?.reviews.count, "the review was never counted at all").toBe(1);
    expect(await pageCache.getCachedPage(type.key, entry.slug, "en")).not.toBeNull();

    await setUgcPrivate(
      { id: user.id, reach: { organizationId: ROOT_ORGANIZATION_ID, orgScope: "all_orgs" } },
      review.id,
      true,
    );

    const after = await getContentPage(type.key, entry.slug, {});
    expect(after.ugc?.reviews.count, "the hidden review is still on the page").toBe(0);
    expect(after.ugc?.reviews.average).toBeNull();
  });
});
