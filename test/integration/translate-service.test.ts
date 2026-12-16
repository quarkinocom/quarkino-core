import { afterAll, beforeEach, describe, expect, it } from "vitest";

/**
 * M28 T28.2 — the validated write-side seam. A translation write must be a
 * registered `(entityType, field)`, an enabled locale, and a well-shaped value;
 * anything else is a keyed 422 and no row is persisted. The default enabled set
 * (no `locales` settings rows) is en + fa, so "de" is a disabled locale here.
 */

const { prisma, resetDatabase } = await import("../helpers/db.js");
const svc = await import("../../src/services/i18n/translate.service.js");
const store = await import("../../src/services/i18n/translation-store.js");
// The write's allow-list is the composed translatable types (M76 T76.2): this
// file calls the service with no app, so it composes them.
const { composeFirstParty } = await import("../helpers/composition.js");
await composeFirstParty();

async function statusOf(fn: () => Promise<unknown>): Promise<number> {
  try {
    await fn();
    return 200;
  } catch (e) {
    return (e as { statusCode?: number }).statusCode ?? 500;
  }
}

describe("translate.service write-side (M28 T28.2)", () => {
  beforeEach(async () => resetDatabase());
  afterAll(async () => resetDatabase());

  it("persists a valid text translation and reads it back through the store", async () => {
    await svc.writeTranslation({
      entityType: "term",
      entityId: "t1",
      field: "name",
      locale: "fa",
      value: "کفش",
    });
    const one = await store.loadOneEntityTranslations("term", "t1");
    expect(one).toEqual({ name: { fa: "کفش" } });
  });

  it("serializes + persists a json-labels value", async () => {
    await svc.writeTranslation({
      entityType: "specKey",
      entityId: "k1",
      field: "options",
      locale: "fa",
      value: { new: "نو", used: "کارکرده" },
    });
    const one = await store.loadOneEntityTranslations("specKey", "k1");
    expect(one.options?.fa).toBe(JSON.stringify({ new: "نو", used: "کارکرده" }));
  });

  it("rejects an unregistered field with 422 and stores nothing", async () => {
    const status = await statusOf(() =>
      svc.writeTranslation({
        entityType: "term",
        entityId: "t1",
        field: "slug",
        locale: "fa",
        value: "kafsh",
      }),
    );
    expect(status).toBe(422);
    expect(await prisma.translation.count()).toBe(0);
  });

  it("rejects a disabled locale with 422 (assertEnabledLocale)", async () => {
    const status = await statusOf(() =>
      svc.writeTranslation({
        entityType: "term",
        entityId: "t1",
        field: "name",
        locale: "de",
        value: "Schuhe",
      }),
    );
    expect(status).toBe(422);
    expect(await prisma.translation.count()).toBe(0);
  });

  it("rejects a too-long text value with 422", async () => {
    const status = await statusOf(() =>
      svc.writeTranslation({
        entityType: "term",
        entityId: "t1",
        field: "name",
        locale: "fa",
        value: "x".repeat(500),
      }),
    );
    expect(status).toBe(422);
    expect(await prisma.translation.count()).toBe(0);
  });

  it("clears a translation (registry-checked)", async () => {
    await svc.writeTranslation({
      entityType: "term",
      entityId: "t1",
      field: "name",
      locale: "fa",
      value: "کفش",
    });
    await svc.clearTranslation("term", "t1", "name", "fa");
    expect(await store.loadOneEntityTranslations("term", "t1")).toEqual({});
  });
});
