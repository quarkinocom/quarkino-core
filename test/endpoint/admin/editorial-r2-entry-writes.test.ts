import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Entry writes, round 2 of #14: F-383, F-384, F-385, F-401, F-402, F-403.
 */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { setEntryParent } = await import("../../../src/services/content/entry-move.service.js");
const { rootAccess } = await import("../../helpers/access.js");
const { normalizeHierarchyConfig } =
  await import("../../../src/models/content/content-relations.config.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const unique = () => Math.random().toString(36).slice(2, 10);
type Headers = Record<string, string | undefined>;
const call = (
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  headers: Headers,
  url: string,
  payload?: Record<string, unknown>,
) => app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

/** A routable type with a shared, unique `sku`. */
async function world(H: Headers, config?: Record<string, unknown>) {
  const typeKey = `art-${unique()}`;
  const typeId = (
    await call("POST", H, "/admin/content-types", {
      key: typeKey,
      name: "Article",
      kind: "COLLECTION",
      isRoutable: true,
      ...(config ? { config } : {}),
    })
  ).json().contentType.id as string;
  const sku =
    (await prisma.contentFieldDefinition.findUnique({ where: { key: "sku" } })) ??
    (await prisma.contentFieldDefinition.create({
      data: { key: "sku", label: "SKU", type: "TEXT", config: { shared: true, unique: true } },
    }));
  expect(
    (await call("POST", H, `/admin/content-types/${typeId}/fields`, { fieldId: sku.id }))
      .statusCode,
  ).toBe(200);
  return { typeKey, typeId };
}

async function makeEntry(
  H: Headers,
  typeId: string,
  data: Record<string, unknown> = {},
  extra = {},
) {
  const res = await call("POST", H, "/admin/entries", {
    contentTypeId: typeId,
    title: "Hello",
    slug: `p-${unique()}`,
    data,
    ...extra,
  });
  expect(res.statusCode, res.body.slice(0, 240)).toBe(201);
  return res.json().entry as { id: string; slug: string; version: string; locale: string };
}

describe("POST /admin/entries — F-383: a language that is not enabled is refused", () => {
  it("🔴 F-383: locale 'de' is 422; no locale takes the instance's default", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const refused = await call("POST", H, "/admin/entries", {
      contentTypeId: w.typeId,
      title: "Hallo",
      slug: "hallo",
      locale: "de",
      data: {},
    });
    expect(refused.statusCode, refused.body.slice(0, 200)).toBe(422);
    expect(await prisma.entry.count({ where: { slug: "hallo" } })).toBe(0);

    const { getDefaultLocale } = await import("../../../src/services/i18n/locale-settings.js");
    const made = await makeEntry(H, w.typeId, {});
    expect(made.locale).toBe(await getDefaultLocale());
  });
});

describe("PATCH /admin/entries/{id} — F-384: a stale version is 409 (already true, pinned)", () => {
  it("F-384: a save based on an older version is refused and changes nothing", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const entry = await makeEntry(H, w.typeId, {});
    const first = await call("PATCH", H, `/admin/entries/${entry.id}`, {
      title: "Second",
      version: entry.version,
    });
    expect(first.statusCode, first.body.slice(0, 200)).toBe(200);
    const stale = await call("PATCH", H, `/admin/entries/${entry.id}`, {
      title: "Third",
      version: entry.version,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.key).toBe("common.changed_since_read");
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: entry.id } })).title).toBe(
      "Second",
    );
  });
});

describe("DELETE /admin/entries/{id} — F-385: lifting children writes redirects", () => {
  it("🔴 F-385: deleting a section redirects the old address of the page below it", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const type = await prisma.contentType.create({
      data: {
        key: "page",
        name: "Page",
        kind: "COLLECTION",
        isRoutable: true,
        config: {
          hierarchy: {
            ...normalizeHierarchyConfig({ enabled: true, maxDepth: 10, composedUrls: true }),
          },
        },
      },
    });
    const make = (slug: string) =>
      prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: slug,
          slug,
          urlEncode: slug,
          status: "PUBLISHED",
          publishedAt: new Date(),
          data: {},
        },
      });
    const hub = await make("hub");
    const section = await make("section");
    const leaf = await make("leaf");
    await setEntryParent(section.id, hub.id, rootAccess());
    await setEntryParent(leaf.id, section.id, rootAccess());
    await prisma.redirect.deleteMany({});

    const res = await call("DELETE", H, `/admin/entries/${section.id}`);
    expect(res.statusCode, res.body.slice(0, 200)).toBeLessThan(300);

    const redirects = await prisma.redirect.findMany({ orderBy: { sourcePath: "asc" } });
    expect(redirects.map((r) => [r.sourcePath, r.target])).toContainEqual([
      "/hub/section/leaf",
      "/hub/leaf",
    ]);
  });
});

describe("translation links — F-401: a code's claim moves with the entry", () => {
  it("🔴 F-401: after two products are linked, a save of the one that joined is accepted", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const en = await makeEntry(H, w.typeId, { sku: `A-${unique()}` });
    const code = `B-${unique()}`;
    const fa = await makeEntry(H, w.typeId, { sku: code }, { locale: "fa" });
    const link = await call("POST", H, `/admin/entries/${en.id}/translations/link`, {
      targetEntryId: fa.id,
    });
    expect(link.statusCode, link.body.slice(0, 200)).toBe(200);
    const save = await call("PATCH", H, `/admin/entries/${fa.id}`, {
      data: { sku: code },
    });
    expect(save.statusCode, save.body.slice(0, 200)).toBe(200);
  });

  it("🔴 F-401: an entry that leaves a group of its own keeps its code, and saves", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const code = `C-${unique()}`;
    const entry = await makeEntry(H, w.typeId, { sku: code });
    const out = await call("DELETE", H, `/admin/entries/${entry.id}/translations/link`);
    expect(out.statusCode, out.body.slice(0, 200)).toBeLessThan(300);
    const save = await call("PATCH", H, `/admin/entries/${entry.id}`, { data: { sku: code } });
    expect(save.statusCode, save.body.slice(0, 200)).toBe(200);
  });
});

describe("one live entry per translation group and language — F-402", () => {
  it("🔴 F-402: the database refuses a second live entry of one language in a group", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const en = await makeEntry(H, w.typeId, {});
    const row = await prisma.entry.findUniqueOrThrow({ where: { id: en.id } });
    await expect(
      prisma.entry.create({
        data: {
          contentTypeId: row.contentTypeId,
          title: "Twin",
          slug: `twin-${unique()}`,
          urlEncode: `twin-${unique()}`,
          locale: row.locale,
          translationGroupId: row.translationGroupId,
          data: {},
        },
      }),
    ).rejects.toThrow(/entries_translation_group_locale_live|Unique/);
  });

  it("🔴 F-402: two translations asked for at once leave one, and the other is 409", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const en = await makeEntry(H, w.typeId, {});
    const asks = await Promise.all(
      [0, 1].map(() =>
        call("POST", H, `/admin/entries/${en.id}/translations`, { locale: "fa", mode: "blank" }),
      ),
    );
    expect(asks.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const group = (await prisma.entry.findUniqueOrThrow({ where: { id: en.id } }))
      .translationGroupId;
    expect(await prisma.entry.count({ where: { translationGroupId: group, locale: "fa" } })).toBe(
      1,
    );
  });
});

describe("DELETE and restore — F-403: the trash releases a code and the restore claims it again", () => {
  it("🔴 F-403: a deleted product's code is free for another; its restore is then 409, and 200 when free", async () => {
    const H = { cookie: (await asAdmin(app)).cookie };
    const w = await world(H);
    const code = `D-${unique()}`;
    const first = await makeEntry(H, w.typeId, { sku: code });
    expect((await call("DELETE", H, `/admin/entries/${first.id}`)).statusCode).toBeLessThan(300);

    const second = await makeEntry(H, w.typeId, { sku: code });
    const taken = await call("POST", H, `/admin/entries/${first.id}/restore`);
    expect(taken.statusCode, taken.body.slice(0, 200)).toBe(409);
    expect(
      (await prisma.entry.findUniqueOrThrow({ where: { id: first.id } })).deletedAt,
    ).not.toBeNull();

    expect((await call("DELETE", H, `/admin/entries/${second.id}`)).statusCode).toBeLessThan(300);
    const back = await call("POST", H, `/admin/entries/${first.id}/restore`);
    expect(back.statusCode, back.body.slice(0, 200)).toBe(200);
    // …and it holds the code again: a save is accepted, a third product is refused.
    expect(
      (await call("PATCH", H, `/admin/entries/${first.id}`, { data: { sku: code } })).statusCode,
    ).toBe(200);
    const third = await call("POST", H, "/admin/entries", {
      contentTypeId: w.typeId,
      title: "Third",
      slug: `t-${unique()}`,
      data: { sku: code },
    });
    expect(third.statusCode).toBe(409);
  });
});
