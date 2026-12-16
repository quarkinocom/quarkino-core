import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * M28 T28.12 — the multilingual capstone. Proves, end-to-end, the cross-cutting
 * guarantees a fresh context can rely on:
 *   ③ a NEW language needs ZERO schema change — enable a mock 3rd locale (`de`)
 *      by a registry line + a setting + data, then translate and read it;
 *   D2 whole-page content does NOT fall back across locales — a missing-locale
 *      entry is 404 + `availableLocales`, never another language's body;
 *   D5  a published entry is fetchable by its stable url-key, unchanged across a
 *      post-publish title edit;
 *   ④ localized reads add O(1) batched translation queries (no N+1).
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustLocaleConfig } = await import("../../src/services/i18n/locale-settings.js");
const { addLocaleForTests, removeLocaleForTests } = await import("../../src/i18n/locales.js");

// The "mock 3rd locale": a NEW language is a locale — no migration. An operator
// brings one in a locales directory (M72 T72.6, `i18n-locales-directory.test.ts`).

describe("multilingual content e2e (M28 T28.12)", () => {
  let app: FastifyInstance;
  let cookie: string;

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
    vi.clearAllMocks();
    fakeRedis.store.clear();
    const admin = await prisma.user.create({
      data: { email: "admin@x.com", role: "ADMIN" },
    });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    // Enable en + fa + de (data + registry line only — no schema change).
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
  afterEach(async () => {
    await bustLocaleConfig();
  });

  const get = (url: string) => app.inject({ method: "GET", url });
  const put = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PUT", url, headers: { cookie }, payload });
  const patch = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url, headers: { cookie }, payload });

  async function makeTerm(name: string, slug: string, taxonomyKey = "cat") {
    const tax =
      (await prisma.taxonomy.findUnique({ where: { key: taxonomyKey } })) ??
      (await prisma.taxonomy.create({
        data: { key: taxonomyKey, name: "Cat", hierarchical: true, contentTypeKeys: [] },
      }));
    return prisma.term.create({
      data: { taxonomyId: tax.id, name, slug, path: "/", depth: 0 },
    });
  }

  it("adds a 3rd locale (de) with NO migration — translate + read (NFR ③)", async () => {
    const term = await makeTerm("Guides", "guides");
    const write = await put(`/admin/i18n/translatable/term/${term.id}`, {
      locale: "de",
      values: { name: "Anleitungen" },
    });
    expect(write.statusCode).toBe(200); // de is a valid enabled locale — no schema touched

    const tree = await get(`/taxonomies/cat?locale=de`);
    expect(tree.statusCode).toBe(200);
    expect(JSON.stringify(tree.json())).toContain("Anleitungen");
  });

  it("serves a missing-locale entry as 404 + availableLocales — never another locale's body (D2)", async () => {
    const type = await prisma.contentType.create({
      data: { key: "page", name: "Page", kind: "COLLECTION", isRoutable: true },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        translationGroupId: "grp",
        slug: "about",
        urlEncode: "about",
        title: "About us",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        translationGroupId: "grp",
        slug: "about",
        urlEncode: "about",
        title: "درباره ما",
        locale: "fa",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

    // de exists as a locale but this entry has no de sister → 404 + availability.
    const de = await get(`/content/page/about?locale=de`);
    expect(de.statusCode).toBe(404);
    const body = de.json();
    const availLocales = body.error.details.availableLocales
      .map((a: { locale: string }) => a.locale)
      .sort();
    expect(availLocales).toEqual(["en", "fa"]);
    expect(JSON.stringify(body)).not.toContain("About us"); // never leaks another body
    expect(JSON.stringify(body)).not.toContain("درباره ما");

    // The languages that DO exist serve their own content, no fallback.
    expect((await get(`/content/page/about?locale=fa`)).json().title).toBe("درباره ما");
    expect((await get(`/content/page/about?locale=en`)).json().title).toBe("About us");
  });

  it("fetches by the stable url-key, unchanged across a post-publish title edit (D5c)", async () => {
    const type = await prisma.contentType.create({
      data: { key: "post", name: "Post", kind: "COLLECTION", isRoutable: true },
    });
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        slug: "hello",
        urlEncode: "hello",
        title: "Hello",
        locale: "en",
        status: "PUBLISHED",
        publishedAt: new Date(),
        data: {},
      },
    });

    const before = await get(`/content/post/by-url/hello?locale=en`);
    expect(before.statusCode).toBe(200);
    expect(before.json().title).toBe("Hello");

    // Rename after publish → the url-key must NOT change (backward-compat, D5c).
    const renamed = await patch(`/admin/entries/${entry.id}`, { title: "Hello, World" });
    expect(renamed.statusCode).toBe(200);

    const after = await get(`/content/post/by-url/hello?locale=en`);
    expect(after.statusCode).toBe(200);
    expect(after.json().title).toBe("Hello, World");
    const row = await prisma.entry.findUnique({ where: { id: entry.id } });
    expect(row?.urlEncode).toBe("hello"); // stable key
  });

  it("localizes an admin setting label for a 3rd locale (translate → read)", async () => {
    await prisma.setting.create({
      data: {
        key: "site_title",
        group: "general",
        label: "Site title",
        type: "TEXT",
        value: "Demo Site",
      },
    });
    const write = await put(`/admin/i18n/translatable/setting/site_title`, {
      locale: "de",
      values: { label: "Seitentitel" },
    });
    expect(write.statusCode).toBe(200);

    const authed = await app.inject({
      method: "GET",
      url: `/admin/settings?group=general&locale=de`,
      headers: { cookie },
    });
    expect(authed.statusCode).toBe(200);
    const setting = authed.json().settings.find((s: { key: string }) => s.key === "site_title");
    expect(setting.label).toBe("Seitentitel");
    expect(setting.value).toBe("Demo Site"); // value never translated
  });

  it("localized term-tree read adds O(1) batched translation queries (NFR ④)", async () => {
    for (const [name, slug] of [
      ["Guides", "guides"],
      ["Visas", "visas"],
      ["Housing", "housing"],
    ] as const) {
      const term = await makeTerm(name, slug);
      await put(`/admin/i18n/translatable/term/${term.id}`, {
        locale: "de",
        values: { name: `${name}-de` },
      });
    }

    fakeRedis.store.clear(); // cold caches so the batched load is counted
    const realFindMany = prisma.translation.findMany.bind(prisma.translation);
    let translationLoads = 0;
    prisma.translation.findMany = ((args: unknown) => {
      translationLoads += 1;
      return realFindMany(args as never);
    }) as typeof prisma.translation.findMany;

    try {
      const tree = await get(`/taxonomies/cat?locale=de`);
      expect(tree.statusCode).toBe(200);
    } finally {
      prisma.translation.findMany = realFindMany as typeof prisma.translation.findMany;
    }

    // Bounded batched loads (one per entity type: taxonomy + terms) for the
    // whole tree of 3 terms — NOT one per term (that would be 3+).
    expect(translationLoads).toBeLessThanOrEqual(2);
  });
});
