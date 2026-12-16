import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * M28 T28.1 — the generic mapping-i18n store: idempotent upserts, the batched
 * single-query loader (the no-N+1 guarantee), the cache-backed store round-trip,
 * entity-scoped delete, and the reverse url-key lookup. Translations don't FK to
 * their parent, so synthetic ids keep this test isolated from the content models.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const repo = await import("../../src/repositories/i18n/translation.repository.js");
const store = await import("../../src/services/i18n/translation-store.js");

/**
 * Count `findMany` calls while keeping the real query — a plain monkey-patch (not
 * `vi.spyOn`, which doesn't call through on Prisma's delegate proxies here). The
 * `run` callback restores the original in a `finally`, so nothing leaks.
 */
async function withFindManyCount<T>(run: (getCount: () => number) => Promise<T>): Promise<T> {
  const original = prisma.translation.findMany;
  let calls = 0;
  prisma.translation.findMany = ((...args: Parameters<typeof original>) => {
    calls += 1;
    return (original as (...a: unknown[]) => unknown).apply(prisma.translation, args);
  }) as typeof original;
  try {
    return await run(() => calls);
  } finally {
    prisma.translation.findMany = original;
  }
}

describe("Translation store (M28 T28.1)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("upserts idempotently on the natural key and reads back per entity (AC1)", async () => {
    await repo.upsertTranslation({
      entityType: "term",
      entityId: "t1",
      field: "name",
      locale: "fa",
      value: "کفش",
    });
    // Same tuple again with a new value → UPDATE, not a duplicate row.
    await repo.upsertTranslation({
      entityType: "term",
      entityId: "t1",
      field: "name",
      locale: "fa",
      value: "کفش‌ها",
    });

    const rows = await repo.findForEntity("term", "t1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ field: "name", locale: "fa", value: "کفش‌ها" });
  });

  it("hydrates many entities in ONE query — the no-N+1 guarantee (AC2)", async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `term-${i}`);
    await prisma.translation.createMany({
      data: ids.map((id) => ({
        entityType: "term",
        entityId: id,
        field: "name",
        locale: "fa",
        value: `نام-${id}`,
      })),
    });

    await withFindManyCount(async (getCount) => {
      const bundle = await repo.loadTranslations("term", ids, ["fa"]);
      expect(getCount()).toBe(1);
      expect(bundle.size).toBe(50);
      expect(bundle.get("term-7")).toEqual({ name: { fa: "نام-term-7" } });
    });
  });

  it("nests field → locale → value across mixed fields and locales", async () => {
    await prisma.translation.createMany({
      data: [
        { entityType: "specKey", entityId: "k1", field: "label", locale: "fa", value: "حافظه" },
        { entityType: "specKey", entityId: "k1", field: "label", locale: "de", value: "Speicher" },
        { entityType: "specKey", entityId: "k1", field: "unit", locale: "fa", value: "گیگابایت" },
      ],
    });

    const bundle = await repo.loadTranslations("specKey", ["k1"]);
    expect(bundle.get("k1")).toEqual({
      label: { fa: "حافظه", de: "Speicher" },
      unit: { fa: "گیگابایت" },
    });
  });

  it("round-trips through the cache-backed store and reflects writes (AC3)", async () => {
    await store.writeEntityTranslation({
      entityType: "setting",
      entityId: "site_title",
      field: "label",
      locale: "fa",
      value: "عنوان سایت",
    });
    let one = await store.loadOneEntityTranslations("setting", "site_title");
    expect(one).toEqual({ label: { fa: "عنوان سایت" } });

    // A subsequent write busts the entity and is reflected on the next read.
    await store.writeEntityTranslation({
      entityType: "setting",
      entityId: "site_title",
      field: "label",
      locale: "fa",
      value: "عنوان تازه",
    });
    one = await store.loadOneEntityTranslations("setting", "site_title");
    expect(one.label?.fa).toBe("عنوان تازه");
  });

  it("returns an empty record for an entity with no translations (never undefined)", async () => {
    const one = await store.loadOneEntityTranslations("term", "missing");
    expect(one).toEqual({});
  });

  it("removes every field × locale row for one entity in one call (AC4)", async () => {
    await prisma.translation.createMany({
      data: [
        { entityType: "term", entityId: "t9", field: "name", locale: "fa", value: "الف" },
        { entityType: "term", entityId: "t9", field: "description", locale: "fa", value: "ب" },
        { entityType: "term", entityId: "t9", field: "name", locale: "de", value: "c" },
        { entityType: "term", entityId: "keep", field: "name", locale: "fa", value: "بمان" },
      ],
    });

    const removed = await repo.deleteForEntity("term", "t9");
    expect(removed).toBe(3);
    expect(await repo.findForEntity("term", "t9")).toHaveLength(0);
    // A sibling entity is untouched.
    expect(await repo.findForEntity("term", "keep")).toHaveLength(1);
  });

  it("reverse-resolves an entity by its per-locale value — the url-key lookup (AC5/D5)", async () => {
    await prisma.translation.createMany({
      data: [
        {
          entityType: "term",
          entityId: "shoes",
          field: "urlEncode",
          locale: "fa",
          value: "%DA%A9%D9%81%D8%B4",
        },
        {
          entityType: "term",
          entityId: "bags",
          field: "urlEncode",
          locale: "fa",
          value: "%DA%A9%DB%8C%D9%81",
        },
      ],
    });

    const id = await store.findEntityIdByValue("term", "urlEncode", "fa", "%DA%A9%D9%81%D8%B4");
    expect(id).toBe("shoes");
    const miss = await store.findEntityIdByValue("term", "urlEncode", "fa", "nope");
    expect(miss).toBeNull();
  });

  it("empty id set short-circuits with no query", async () => {
    await withFindManyCount(async (getCount) => {
      const bundle = await repo.loadTranslations("term", []);
      expect(bundle.size).toBe(0);
      expect(getCount()).toBe(0);
    });
  });
});
