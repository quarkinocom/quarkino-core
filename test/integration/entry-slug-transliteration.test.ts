import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createEntryForAdmin, updateEntryForAdmin } =
  await import("../../src/services/content/entry-admin.service.js");
const { SLUG_TRANSLITERATION_KEY } = await import("../../src/services/content/entry-slug.js");
const { bustRedirects } = await import("../../src/lib/cache/redirect-cache.js");

/**
 * The slug pipeline through the instance setting, end to end (M61 T61.5).
 *
 * The owner's ruling (#459, 2026-09-05) closed the option set at three and
 * made `keep` the default: the script survives in the URL, percent-encoded at
 * the wire. The default-path cases below therefore exercise `keep`; `latin`
 * and `strip` are pinned explicitly by the instances that choose them.
 */
describe("slug transliteration through the instance setting (T61.5)", () => {
  let app: FastifyInstance;
  let typeId: string;
  let authorId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    await bustRedirects();
    const type = await prisma.contentType.create({
      data: { key: "article", name: "Article", kind: "COLLECTION", isRoutable: true },
    });
    typeId = type.id;
    const author = await prisma.user.create({
      data: { email: `slug-${Math.random().toString(36).slice(2)}@x.test`, role: "ADMIN" },
    });
    authorId = author.id;
  });

  const setStandard = (value: string) =>
    prisma.setting.upsert({
      where: { key: SLUG_TRANSLITERATION_KEY },
      create: {
        key: SLUG_TRANSLITERATION_KEY,
        group: "seo",
        label: "Slug transliteration",
        type: "SELECT",
        value,
      },
      update: { value },
    });

  const makeEntry = (slug: string, title = slug) =>
    createEntryForAdmin({ contentTypeId: typeId, title, slug, data: {} }, authorId, rootAccess());

  it("slugifies an accented-Latin title end to end, with no Setting row (the default path)", async () => {
    // `resetDatabase` truncates settings, so this IS the out-of-the-box state:
    // the resolver defaults without a row rather than failing without one —
    // and `keep`, the default, is byte-identical to `latin` here.
    const entry = await makeEntry("Café Crème");
    expect(entry.slug).toBe("cafe-creme");
  });

  it("keeps a Persian title as a Persian slug under the default standard — the #459 ruling", async () => {
    const entry = await makeEntry("گوشی هوشمند گلکسی");
    expect(entry.slug).toBe("گوشی-هوشمند-گلکسی");
    const cjk = await makeEntry("中文标题");
    expect(cjk.slug).toBe("中文标题");
  });

  it("romanises a CJK title to pinyin for an instance that chooses latin (AC 3)", async () => {
    await setStandard("latin");
    const entry = await makeEntry("中文标题");
    expect(entry.slug).toBe("zhong-wen-biao-ti");
  });

  it("under strip, a wholly non-Latin title is refused with the existing error — the pinned opt-out", async () => {
    // 🔴 422 since W7.21, not 400. The message key is deliberately unchanged —
    // the refusal is the same one — but `slug` is a request-body field the
    // caller named, so it carries `details.fields` and the status that goes
    // with it (`docs/api-contract-standards.md` §1). One endpoint answering a
    // bad `slug` two ways is what W7.15 closed on four other surfaces.
    await setStandard("strip");
    await expect(makeEntry("中文标题")).rejects.toMatchObject({
      statusCode: 422,
      messageKey: "entry.slug_needs_alnum",
    });
    await expect(makeEntry("کیف چرم دست‌دوز")).rejects.toMatchObject({
      statusCode: 422,
      messageKey: "entry.slug_needs_alnum",
    });
  });

  it("mints a redirect when a published entry's slug changes through the new pipeline, and walks it (AC 5, D61.4)", async () => {
    await setStandard("latin");
    const entry = await makeEntry("old-coat");
    await prisma.entry.update({
      where: { id: entry.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });

    // The new slug arrives as a CJK title and leaves as its transliteration —
    // the redirect must be from the OLD public path to the NEW one.
    const updated = await updateEntryForAdmin(
      entry.id,
      { slug: "中文标题" },
      authorId,
      rootAccess(),
    );
    expect(updated.slug).toBe("zhong-wen-biao-ti");

    const redirect = await prisma.redirect.findUnique({ where: { sourcePath: "/old-coat" } });
    expect(redirect).not.toBeNull();
    expect(redirect!.target).toBe("/zhong-wen-biao-ti");
    expect(redirect!.provenance).toBe("AUTOMATIC");

    const res = await app.inject({ method: "GET", url: "/old-coat" });
    expect(res.statusCode).toBe(301);
    expect(res.headers.location).toBe("/zhong-wen-biao-ti");
  });

  it("mints and walks a redirect between two PERSIAN paths — the wire form finds the stored IRI", async () => {
    // The stored path is the readable IRI (`/کیف-چرم`); the request arrives
    // percent-encoded (RFC 3986). The walk only works if the lookup meets the
    // request in ONE of those forms consistently — this is the case the
    // `keep` ruling makes real.
    const entry = await makeEntry("کیف چرم");
    expect(entry.slug).toBe("کیف-چرم");
    await prisma.entry.update({
      where: { id: entry.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });

    const updated = await updateEntryForAdmin(
      entry.id,
      { slug: "کیف چرم دست‌دوز" },
      authorId,
      rootAccess(),
    );
    expect(updated.slug).toBe("کیف-چرم-دست-دوز");

    const redirect = await prisma.redirect.findUnique({ where: { sourcePath: "/کیف-چرم" } });
    expect(redirect).not.toBeNull();
    expect(redirect!.target).toBe("/کیف-چرم-دست-دوز");

    // The browser sends the encoded form; the redirect must still answer.
    const res = await app.inject({ method: "GET", url: `/${encodeURIComponent("کیف-چرم")}` });
    expect(res.statusCode).toBe(301);
    expect(decodeURIComponent(res.headers.location as string)).toBe("/کیف-چرم-دست-دوز");
  });

  it("re-slugs nothing that already exists (AC 6): a corrupted-vintage slug survives unrelated edits", async () => {
    // A row minted by the pre-#702 implementation. It is DATA now — the fix
    // applies forward, and no write that leaves `slug` alone may touch it.
    const vintage = await prisma.entry.create({
      data: {
        contentTypeId: typeId,
        title: "Café Crème",
        slug: "caf-cr-me",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

    await updateEntryForAdmin(vintage.id, { title: "Café Crème (2026)" }, authorId, rootAccess());

    const after = await prisma.entry.findUniqueOrThrow({ where: { id: vintage.id } });
    expect(after.slug).toBe("caf-cr-me");
    // And no redirect was minted, because the public path did not move.
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("keeps the existing collision rule on transliterated output (AC 7): same slug, 409", async () => {
    // Two DIFFERENT titles, one transliterated slug.
    await makeEntry("Café Crème");
    await expect(makeEntry("Cafe: Creme!")).rejects.toMatchObject({
      statusCode: 409,
      messageKey: "entry.slug_exists",
    });
  });

  it("applies a changed setting to new slugs only (AC 8): stored rows keep their vintage", async () => {
    await setStandard("latin");
    const early = await makeEntry("中文标题");
    expect(early.slug).toBe("zhong-wen-biao-ti");

    await setStandard("strip");

    // The stored slug is untouched by the setting changing…
    const stored = await prisma.entry.findUniqueOrThrow({ where: { id: early.id } });
    expect(stored.slug).toBe("zhong-wen-biao-ti");

    // …and only NEW slugs answer to the new standard.
    await expect(makeEntry("北京大学")).rejects.toMatchObject({
      statusCode: 422,
      messageKey: "entry.slug_needs_alnum",
    });

    // Switching back is equally forward-only: the two vintages coexist.
    await setStandard("latin");
    const late = await makeEntry("北京大学");
    expect(late.slug).toBe("bei-jing-da-xue");
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: early.id } })).slug).toBe(
      "zhong-wen-biao-ti",
    );
  });
});
