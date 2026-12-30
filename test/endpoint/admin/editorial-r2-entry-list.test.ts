import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Entry list, round 2 of #14: F-382. */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asOperatorIn } = await import("../../helpers/actors.js");
const { pageType, entryOf } = await import("../../helpers/editorial-r2.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

describe("GET /admin/entries — F-382: a search with isTemplate answers, filtered", () => {
  it("🔴 F-382: q with isTemplate=true lists only templates, and isTemplate=false only the others", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const template = await entryOf(type.id, { title: "Lantern shell", isTemplate: true });
    const plain = await entryOf(type.id, { title: "Lantern page", isTemplate: false });
    const list = async (flag: boolean) => {
      const res = await app.inject({
        method: "GET",
        url: `/admin/entries?q=lantern&isTemplate=${flag}`,
        headers: { cookie: admin.cookie },
      });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return (res.json().entries as { id: string }[]).map((e) => e.id);
    };
    expect(await list(true)).toEqual([template.id]);
    expect(await list(false)).toEqual([plain.id]);
  });
});

describe("GET /admin/entries — `q` searches every language, and with `locale` one", () => {
  type Listed = { entries: { id: string; locale: string }[]; total: number };
  const search = async (cookie: string, q: string, rest = "", headers = {}) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/entries?q=${encodeURIComponent(q)}${rest}`,
      headers: { cookie, ...headers },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const body = res.json() as Listed;
    return { ids: body.entries.map((entry) => entry.id), total: body.total };
  };

  it("🔴 finds a Persian entry on an English instance, and only in the language named", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const fa = await entryOf(type.id, { title: "فانوس دریایی", locale: "fa" });
    await entryOf(type.id, { title: "Lighthouse", locale: "en" });

    expect(await search(admin.cookie, "فانوس")).toEqual({ ids: [fa.id], total: 1 });
    expect(await search(admin.cookie, "فانوس", "&locale=fa")).toEqual({ ids: [fa.id], total: 1 });
    expect(await search(admin.cookie, "فانوس", "&locale=en")).toEqual({ ids: [], total: 0 });
  });

  it("lists sister entries as rows of their own, each once, with a `total` that pages agree with", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const en = await entryOf(type.id, { title: "Lantern", locale: "en" });
    const fa = await entryOf(type.id, {
      title: "Lantern فانوس",
      locale: "fa",
      translationGroupId: en.translationGroupId,
    });
    const both = await search(admin.cookie, "lantern");
    expect(both.total).toBe(2);
    expect([...both.ids].sort()).toEqual([en.id, fa.id].sort());
    const pages = [];
    for (const page of [1, 2]) {
      pages.push(...(await search(admin.cookie, "lantern", `&pageSize=1&page=${page}`)).ids);
    }
    expect(pages).toEqual(both.ids);
  });

  it("orders by relevance across the languages: a title match in either leads a match in the text", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const weak = await entryOf(type.id, {
      title: "Other",
      locale: "en",
      seo: { metaDescription: "lantern" },
    });
    const strong = await entryOf(type.id, { title: "lantern", locale: "fa" });
    expect((await search(admin.cookie, "lantern")).ids).toEqual([strong.id, weak.id]);
  });

  it("each language keeps its own rules: English by its stem, another by the word", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const en = await entryOf(type.id, { title: "Running shoes", locale: "en" });
    await entryOf(type.id, { title: "run", locale: "fa", slug: "fa-run" });
    // `runs` is `run` in English, and in Persian no word anybody wrote.
    expect((await search(admin.cookie, "runs")).ids).toEqual([en.id]);
  });

  it("🔒 the trash, a filter and a narrowed grant hold in every language", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const live = await entryOf(type.id, { title: "Lantern a", locale: "fa" });
    const gone = await entryOf(type.id, { title: "Lantern b", locale: "fa" });
    await prisma.entry.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const live2 = await entryOf(type.id, { title: "Lantern c", locale: "en", status: "PUBLISHED" });
    expect((await search(admin.cookie, "lantern")).ids.sort()).toEqual([live.id, live2.id].sort());
    expect((await search(admin.cookie, "lantern", "&deleted=only")).ids).toEqual([gone.id]);
    expect((await search(admin.cookie, "lantern", "&status=PUBLISHED")).ids).toEqual([live2.id]);

    const shop = await prisma.organization.create({ data: { key: "lantern-shop", name: "Shop" } });
    const operator = await asOperatorIn(app, shop, ["content:manage"]);
    expect(await search(operator.cookie, "lantern", "", operator.headers)).toEqual({
      ids: [],
      total: 0,
    });
  });
});
