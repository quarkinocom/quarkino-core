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
const list = (cookie: string) =>
  app.inject({ method: "GET", url: "/me/saved-articles", headers: { cookie } });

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
