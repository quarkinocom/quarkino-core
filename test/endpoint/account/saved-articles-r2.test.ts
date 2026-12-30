import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => queues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { countQueries } = await import("../../helpers/count-queries.js");
const { setFeature } = await import("../../helpers/features.js");

/** Round 2 of the saved articles (#15): F-444, F-447. */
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
async function article(extra: Record<string, unknown> = {}) {
  const type = await prisma.contentType.create({
    data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
  });
  return prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: `A ${uid()}`,
      slug: `a-${uid()}`,
      status: "PUBLISHED",
      publishedAt: new Date(),
      data: {},
      ...extra,
    },
  });
}
const save = (cookie: string, entryId: string) =>
  app.inject({
    method: "POST",
    url: "/me/saved-articles",
    headers: { cookie },
    payload: { entryId },
  });
const list = (cookie: string, query = "") =>
  app.inject({ method: "GET", url: `/me/saved-articles${query}`, headers: { cookie } });

describe("GET /me/saved-articles?type= — one kind of saved thing, with its card", () => {
  interface Saved {
    entryId: string;
    type: string;
    typeKey: string;
    path: string;
    image: { id: string; url: string } | null;
  }
  const keyOf = async (contentTypeId: string) =>
    (await prisma.contentType.findUniqueOrThrow({ where: { id: contentTypeId } })).key;
  const answer = async (cookie: string, query = "") => {
    const res = await list(cookie, query);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { articles: Saved[]; total: number };
  };

  it("S8, S9 — 🔴 only that type, and `total` counts it alone and only what the reader may open", async () => {
    const { cookie } = await asUser(app);
    const lamp = await article();
    const vase = await article({ contentTypeId: lamp.contentTypeId });
    const hidden = await article({ contentTypeId: lamp.contentTypeId });
    const story = await article();
    for (const { id } of [lamp, vase, hidden, story]) await save(cookie, id);
    await prisma.entry.update({ where: { id: hidden.id }, data: { status: "DRAFT" } });

    const lamps = await answer(cookie, `?type=${await keyOf(lamp.contentTypeId)}&pageSize=1`);
    expect(lamps.articles.map((one) => one.entryId)).toEqual([vase.id]);
    expect(lamps.total).toBe(2);
    expect((await answer(cookie)).total).toBe(3);
    // The home page counts the same ones, by the same key (#364).
    const home = (
      await app.inject({ method: "GET", url: "/me/dashboard", headers: { cookie } })
    ).json();
    expect(Object.keys(home.savedCountByType)).toHaveLength(2);
    for (const [type, count] of Object.entries(home.savedCountByType)) {
      expect((await answer(cookie, `?type=${type}`)).total, type).toBe(count);
    }
    expect(home).toMatchObject({
      savedCount: 3,
      savedCountByType: { [await keyOf(lamp.contentTypeId)]: 2 },
    });
    // A key no type has, as the search and the catalogue answer one: nothing.
    expect(await answer(cookie, "?type=no-such-type")).toMatchObject({ articles: [], total: 0 });
  });

  it("S10 — each has its type, its address and its picture", async () => {
    const { cookie } = await asUser(app);
    const featured = await anAssetIn("org_root");
    const lamp = await article({ data: { featured_image: { assetId: featured } } });
    await prisma.contentType.update({
      where: { id: lamp.contentTypeId },
      data: { config: { pathPattern: "/shop/{slug}" } },
    });
    const story = await article();
    for (const { id } of [lamp, story]) await save(cookie, id);
    const { articles } = await answer(cookie);
    expect(articles).toMatchObject([
      { entryId: story.id, path: `/${story.slug}`, image: null },
      { entryId: lamp.id, path: `/shop/${lamp.slug}`, image: { id: featured } },
    ]);
    expect(articles[1]!.image!.url).toMatch(/^https?:/);
    expect(articles.map((one) => one.typeKey)).toEqual(articles.map((one) => one.type));
  });

  it("S12 — 🔴 a page is as long as was asked, up to the documented 100, here and in the notices", async () => {
    const me = await asUser(app);
    const { contentTypeId } = await article();
    const entries = await prisma.entry.createManyAndReturn({
      data: Array.from({ length: 101 }, (_, i) => ({
        ...{ contentTypeId, title: `T ${i}`, slug: `t-${i}`, status: "PUBLISHED" as const },
        ...{ publishedAt: new Date(), data: {} },
      })),
      select: { id: true },
    });
    await prisma.userRelation.createMany({
      data: entries.map(({ id }) => ({
        ...{ userId: me.id, targetId: id, targetType: "entry", type: "favourite" },
      })),
    });
    await prisma.userNotification.createMany({
      data: entries.map(({ id }) => ({
        userId: me.id,
        kind: "order.shipped",
        title: id,
        body: "b",
      })),
    });

    const saved = (await list(me.cookie, "?pageSize=100")).json();
    expect(saved).toMatchObject({ total: 101, pageSize: 100 });
    expect(saved.articles).toHaveLength(100);
    const notices = (
      await app.inject({
        method: "GET",
        url: "/me/notifications?pageSize=100",
        headers: { cookie: me.cookie },
      })
    ).json();
    expect(notices).toMatchObject({ total: 101, pageSize: 100 });
    expect(notices.notifications).toHaveLength(100);
    expect((await list(me.cookie, "?pageSize=101")).statusCode).toBe(400);
  });

  it("S11 — five saved cost the statements one does", async () => {
    const one = await asUser(app);
    const five = await asUser(app);
    const withPicture = async () =>
      article({ data: { featured_image: { assetId: await anAssetIn("org_root") } } });
    await save(one.cookie, (await withPicture()).id);
    for (let i = 0; i < 5; i += 1) await save(five.cookie, (await withPicture()).id);
    await list(one.cookie);
    await list(five.cookie);
    const forOne = await countQueries(() => list(one.cookie));
    expect(forOne).toBeGreaterThan(0);
    expect(await countQueries(() => list(five.cookie))).toBe(forOne);
  });
});

describe("GET /me/saved-articles — F-444: the total is the rows that can be shown", () => {
  it("a trashed saved article is neither listed nor counted, here or on the dashboard", async () => {
    const user = await asUser(app);
    const kept = await article();
    const gone = await article();
    expect((await save(user.cookie, kept.id)).statusCode).toBe(204);
    expect((await save(user.cookie, gone.id)).statusCode).toBe(204);
    await prisma.entry.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });

    const body = (await list(user.cookie)).json();
    expect(body.articles.map((a: { entryId: string }) => a.entryId)).toEqual([kept.id]);
    expect(body.total).toBe(1);
    const dash = (
      await app.inject({ method: "GET", url: "/me/dashboard", headers: { cookie: user.cookie } })
    ).json();
    expect(JSON.stringify(dash)).toContain('"savedCount":1');
  });
});

describe("/me/saved-articles — F-447: bookmarks depend on the engagement module only", () => {
  it("🔴 F-447: with cases and forms switched off a member still saves, lists and removes", async () => {
    const user = await asUser(app);
    const entry = await article();
    await setFeature("cases", false);
    await setFeature("forms", false);

    expect((await save(user.cookie, entry.id)).statusCode).toBe(204);
    const body = (await list(user.cookie)).json();
    expect(body.total).toBe(1);
    const removed = await app.inject({
      method: "DELETE",
      url: `/me/saved-articles/${entry.id}`,
      headers: { cookie: user.cookie },
    });
    expect(removed.statusCode).toBe(204);
  });
});
