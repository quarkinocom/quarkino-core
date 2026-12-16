import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { deleteEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");
const { addLocaleForTests, removeLocaleForTests } = await import("../../src/i18n/locales.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");

/**
 * A curated rail rendered per locale (M52 T52.7, #718).
 *
 * ## Three locales, not two
 *
 * Two locales let a wrong implementation look right by symmetry — "return the
 * one that is not the anchor" passes every assertion. This instance knows only
 * `en` and `fa` (the kernel's locales), so the third is injected the way
 * `i18n-e2e-content.test.ts` injects it: a locale and a Setting, no schema
 * change, which is itself the property that milestone was proving. The
 * fixture is then `fa` (the anchor), `en` and `de`.
 *
 * ## The delete test is the one that matters
 *
 * Nothing fails without the re-anchor. An editor deletes one locale's draft and
 * the item disappears from EVERY storefront, and the two events do not look
 * related to anybody watching. That is the cost D52.1 accepted when it made the
 * member a real foreign key instead of a `translationGroupId` with none, and
 * this file is where it is paid.
 */
describe("collection locale resolution", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    addLocaleForTests({ code: "de", name: "German", nativeName: "Deutsch", direction: "ltr" });
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    removeLocaleForTests("de");
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    // A locale is only negotiable if the instance has ENABLED it, so a fixture
    // that merely creates `de` entries would silently be answered in English.
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "locales",
        label: "Active locales",
        type: "TEXT",
        value: JSON.stringify(["en", "fa", "de"]),
      },
    });
    await bustLocaleConfig();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);

  const read = (key: string, locale?: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/collections/${key}${locale ? `?locale=${locale}` : "?"}${query}`,
    });

  interface Body {
    items: { ordinal: number; entry?: { id: string; title: string; locale: string } }[];
    total: number;
  }

  async function contentType(key = `ct-${uid()}`) {
    return prisma.contentType.create({ data: { key, name: key, kind: "COLLECTION" } });
  }

  /**
   * One translation group: an entry per locale, all published unless said
   * otherwise. Returns them keyed by locale, and the FIRST is the anchor.
   */
  async function group(
    typeId: string,
    locales: readonly { locale: string; published?: boolean }[],
  ) {
    const translationGroupId = `tg-${uid()}`;
    const made: Record<string, { id: string; locale: string }> = {};
    for (const spec of locales) {
      const entry = await prisma.entry.create({
        data: {
          contentTypeId: typeId,
          translationGroupId,
          locale: spec.locale,
          title: `${spec.locale.toUpperCase()} title`,
          slug: `s-${uid()}`,
          status: spec.published === false ? "DRAFT" : "PUBLISHED",
          ...(spec.published === false ? {} : { publishedAt: new Date() }),
          data: {},
        },
      });
      made[spec.locale] = { id: entry.id, locale: entry.locale };
    }
    return { translationGroupId, byLocale: made };
  }

  async function rail(anchorIds: readonly string[]) {
    const collection = await prisma.collection.create({
      data: { key: `rail-${uid()}`, title: "Rail" },
    });
    await prisma.collectionItem.createMany({
      data: anchorIds.map((entryId, position) => ({
        collectionId: collection.id,
        position,
        entryId,
      })),
    });
    return collection;
  }

  // --- AC 1, AC 2 -----------------------------------------------------------

  it("AC1 — renders the sister for the requested locale, not the stored anchor", async () => {
    // Two groups anchored in OPPOSITE locales, so "return the row that is not
    // the anchor" — the implementation two symmetric fixtures would let
    // through — fails on one of them whichever locale is asked for.
    const type = await contentType();
    const persianAnchor = await group(type.id, [
      { locale: "fa" },
      { locale: "en" },
      { locale: "de" },
    ]);
    const englishAnchor = await group(type.id, [
      { locale: "en" },
      { locale: "fa" },
      { locale: "de" },
    ]);
    const collection = await rail([persianAnchor.byLocale.fa!.id, englishAnchor.byLocale.en!.id]);

    for (const locale of ["fa", "en", "de"] as const) {
      const body = (await read(collection.key, locale)).json() as Body;
      expect(
        body.items.map((i) => i.entry?.id),
        `locale ${locale}`,
      ).toEqual([persianAnchor.byLocale[locale]!.id, englishAnchor.byLocale[locale]!.id]);
      expect(body.items.map((i) => i.entry?.locale)).toEqual([locale, locale]);
    }
  });

  it("AC2 — with no sister in the requested locale, the member is OMITTED", async () => {
    // The declared fallback, and the deciding argument is that the storefront
    // already answers this question everywhere else: `/content/page/:url` with
    // no sister in the asked-for locale is a 404, not the original. A rail that
    // rendered the anchor would be the one place showing a reader content in a
    // language they did not ask for.
    const type = await contentType();
    const translated = await group(type.id, [{ locale: "fa" }, { locale: "de" }]);
    const untranslated = await group(type.id, [{ locale: "fa" }]);
    const collection = await rail([untranslated.byLocale.fa!.id, translated.byLocale.fa!.id]);

    const german = (await read(collection.key, "de")).json() as Body;
    expect(german.items.map((i) => i.entry?.id)).toEqual([translated.byLocale.de!.id]);
    // 🔒 And the total is over what rendered — the omitted member must not be
    // counted, for the same reason T52.6 AC 2 exists.
    expect(german.total).toBe(1);
    // In its own locale the rail is whole, which is why the editor is never
    // told: the cost is stated in the service's doc comment.
    expect(((await read(collection.key, "fa")).json() as Body).total).toBe(2);
  });

  it("AC2 — a sister that EXISTS but is unpublished resolves the other way", async () => {
    // The locale match wins, the publication check then fails, and the member
    // is absent from that locale's rail. Falling back to the anchor here would
    // silently undo a deliberate editorial state and publish the original in
    // its place.
    const type = await contentType();
    const { byLocale } = await group(type.id, [
      { locale: "fa" },
      { locale: "en", published: false },
    ]);
    const collection = await rail([byLocale.fa!.id]);

    expect(((await read(collection.key, "fa")).json() as Body).items).toHaveLength(1);
    const english = (await read(collection.key, "en")).json() as Body;
    expect(english.items).toHaveLength(0);
    expect(english.total).toBe(0);
  });

  // --- AC 3 -----------------------------------------------------------------

  it("AC3 — a product and an article coexist in one collection, both localised", async () => {
    // F2 is the kind of finding a later reader doubts, so it is asserted rather
    // than asserted-in-a-comment: a product IS an `Entry`, of the content type
    // keyed `product`, and nothing about a collection treats it differently.
    const product = await contentType("product");
    const article = await contentType("article");
    const p = await group(product.id, [{ locale: "fa" }, { locale: "en" }]);
    const a = await group(article.id, [{ locale: "fa" }, { locale: "en" }]);
    const collection = await rail([p.byLocale.fa!.id, a.byLocale.fa!.id]);

    const body = (await read(collection.key, "en")).json() as Body;
    expect(body.items.map((i) => i.entry?.id)).toEqual([p.byLocale.en!.id, a.byLocale.en!.id]);
    expect(body.total).toBe(2);
  });

  // --- AC 4, AC 5 -----------------------------------------------------------

  it("AC4 — deleting the anchor while sisters survive RE-ANCHORS instead of orphaning", async () => {
    const type = await contentType();
    const { byLocale } = await group(type.id, [
      { locale: "fa" },
      { locale: "en" },
      { locale: "de" },
    ]);
    const collection = await rail([byLocale.fa!.id]);

    await deleteEntryForAdmin(byLocale.fa!.id, rootAccess());

    // The stored anchor moved to a live sibling…
    const stored = await prisma.collectionItem.findFirstOrThrow({
      where: { collectionId: collection.id },
    });
    expect(stored.entryId).not.toBe(byLocale.fa!.id);
    expect([byLocale.en!.id, byLocale.de!.id]).toContain(stored.entryId);

    // …and the member is still on every storefront, which is the point. Read in
    // each locale, because the failure this guards is invisible in the locale
    // the editor was working in.
    for (const locale of ["en", "de"] as const) {
      const body = (await read(collection.key, locale)).json() as Body;
      expect(body.items, `locale ${locale}`).toHaveLength(1);
      expect(body.items[0]?.entry?.id).toBe(byLocale[locale]!.id);
    }
    // The deleted locale itself is now genuinely untranslated, so it omits —
    // the AC 2 answer, reached by a different route.
    expect(((await read(collection.key, "fa")).json() as Body).items).toHaveLength(0);
  });

  it("AC4 — the re-anchor is skipped when the sister is already a member", async () => {
    // Re-anchoring would collide with `@@unique([collectionId, entryId])`: the
    // rail would be holding the same piece twice. The row is left behind as the
    // hidden one, which is the same outcome as the rail having a single copy.
    const type = await contentType();
    const { byLocale } = await group(type.id, [{ locale: "fa" }, { locale: "en" }]);
    const collection = await rail([byLocale.fa!.id, byLocale.en!.id]);

    await deleteEntryForAdmin(byLocale.fa!.id, rootAccess());

    const rows = await prisma.collectionItem.findMany({
      where: { collectionId: collection.id },
      orderBy: { position: "asc" },
    });
    expect(rows.map((r) => r.entryId)).toEqual([byLocale.fa!.id, byLocale.en!.id]);
    // One copy renders, not two and not none.
    const body = (await read(collection.key, "en")).json() as Body;
    expect(body.items.map((i) => i.entry?.id)).toEqual([byLocale.en!.id]);
  });

  it("AC5 — a soft delete with no surviving sister leaves a hidden row; a real DELETE cascades", async () => {
    const type = await contentType();
    const { byLocale } = await group(type.id, [{ locale: "fa" }]);
    const collection = await rail([byLocale.fa!.id]);

    await deleteEntryForAdmin(byLocale.fa!.id, rootAccess());
    // A soft delete is reversible; removing the curation would not be, so the
    // row stays and simply reads as hidden.
    expect(await prisma.collectionItem.count({ where: { collectionId: collection.id } })).toBe(1);
    expect(((await read(collection.key, "fa")).json() as Body).total).toBe(0);

    // The FK's `onDelete: Cascade` is what answers a real DELETE (T52.2 AC 5).
    await prisma.entry.delete({ where: { id: byLocale.fa!.id } });
    expect(await prisma.collectionItem.count({ where: { collectionId: collection.id } })).toBe(0);
  });

  // --- AC 6 -----------------------------------------------------------------

  it("AC6 — sister resolution costs the same at 100 members as at 3", async () => {
    /**
     * Counted, not timed. A per-member `findSisterInLocale` is fast enough on a
     * fixture this size that a duration assertion would pass with N queries
     * still in it; a query count cannot.
     */
    async function queriesFor(size: number): Promise<number> {
      const type = await contentType();
      const anchors: string[] = [];
      for (let i = 0; i < size; i += 1) {
        const { byLocale } = await group(type.id, [{ locale: "fa" }, { locale: "en" }]);
        anchors.push(byLocale.fa!.id);
      }
      const collection = await rail(anchors);

      let count = 0;
      const tally = (target: object, key: string) => {
        const real = Reflect.get(target, key) as (...args: unknown[]) => unknown;
        const spy = vi.spyOn(target as never, key as never) as unknown as {
          mockImplementation: (fn: (...args: unknown[]) => unknown) => void;
        };
        spy.mockImplementation((...args: unknown[]) => {
          count += 1;
          return real.apply(target, args);
        });
      };
      tally(prisma, "$queryRaw");
      tally(prisma.entry, "findMany");
      tally(prisma.term, "findMany");
      tally(prisma.user, "findMany");

      const res = await read(collection.key, "en", `&pageSize=100`);
      vi.restoreAllMocks();
      expect(((res.json() as Body).items ?? []).length).toBe(size);
      return count;
    }

    const small = await queriesFor(3);
    const large = await queriesFor(100);
    // Two raw reads (the page and its total) and one hydration, whatever N is.
    expect(small).toBe(3);
    expect(large).toBe(small);
  });

  // --- AC 7 -----------------------------------------------------------------

  it("AC7 — the order is identical in every locale", async () => {
    // Resolution changes WHICH row renders, never where it sits. Compared by
    // translation group rather than by entry id, because the ids are supposed
    // to differ — that is the whole feature — and comparing them would assert
    // the opposite of what this means.
    const type = await contentType();
    const groups: Awaited<ReturnType<typeof group>>[] = [];
    for (let i = 0; i < 4; i += 1) {
      groups.push(await group(type.id, [{ locale: "fa" }, { locale: "en" }, { locale: "de" }]));
    }
    const collection = await rail(groups.map((g) => g.byLocale.fa!.id));

    const orderIn = async (locale: string) => {
      const body = (await read(collection.key, locale)).json() as Body;
      const ids = body.items.map((i) => i.entry!.id);
      const groupOf = new Map(
        groups.flatMap((g, index) => Object.values(g.byLocale).map((e) => [e.id, index] as const)),
      );
      return {
        groups: ids.map((id) => groupOf.get(id)),
        ordinals: body.items.map((i) => i.ordinal),
      };
    };

    const fa = await orderIn("fa");
    expect(fa.groups).toEqual([0, 1, 2, 3]);
    expect(await orderIn("en")).toEqual(fa);
    expect(await orderIn("de")).toEqual(fa);
  });
});
