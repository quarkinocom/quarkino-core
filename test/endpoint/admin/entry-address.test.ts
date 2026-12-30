import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** An entry's place in its type's tree and its address on the site, as the panel reads them. */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { pageType, entryOf } = await import("../../helpers/editorial-r2.js");
const { countQueries } = await import("../../helpers/count-queries.js");

let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
});

interface Read {
  id: string;
  parentId: string | null;
  path: string | null;
}
async function call(method: "GET" | "PUT", url: string, payload?: Record<string, unknown>) {
  const res = await app.inject({
    method,
    url,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  return res.json();
}
const one = async (id: string) => (await call("GET", `/admin/entries/${id}`)).entry as Read;
const listed = async () =>
  new Map(
    ((await call("GET", "/admin/entries?pageSize=100")).entries as Read[]).map((e) => [e.id, e]),
  );
const nesting = { hierarchy: { enabled: true, maxDepth: 5, composedUrls: true } };

describe("GET /admin/entries/ — `parentId` and `path`, there and on the single read", () => {
  it("🔴 says where a page hangs and its composed address, the same in the list and the read", async () => {
    const type = await pageType(nesting);
    const hub = await entryOf(type.id, { slug: "hub", status: "PUBLISHED" });
    const piece = await entryOf(type.id, { slug: "piece" });
    await call("PUT", `/admin/entries/${piece.id}/parent`, { parentId: hub.id });

    const rows = await listed();
    for (const read of [rows.get(piece.id)!, await one(piece.id)]) {
      // A draft: the address it will have.
      expect(read).toMatchObject({ parentId: hub.id, path: "/hub/piece" });
    }
    expect(rows.get(hub.id)).toMatchObject({ parentId: null, path: "/hub" });
  });

  it("states a declared canonical path, and a type's own pattern", async () => {
    const plain = await pageType({});
    const declared = await entryOf(plain.id, { seo: { canonicalPath: "/About-Us/" } });
    const patterned = await pageType({ pathPattern: "/news/{slug}" });
    const news = await entryOf(patterned.id, { slug: "today" });
    const rows = await listed();
    expect(rows.get(declared.id)!.path).toBe("/about-us");
    expect(rows.get(news.id)!.path).toBe("/news/today");
  });

  it("is null for a type with no pages of its own, and for a template", async () => {
    const type = await pageType({});
    const template = await entryOf(type.id, { isTemplate: true });
    const part = await prisma.contentType.create({
      data: { key: "part", name: "Part", kind: "COLLECTION", isRoutable: false },
    });
    const block = await entryOf(part.id);
    const rows = await listed();
    expect(rows.get(template.id)!.path).toBeNull();
    expect(rows.get(block.id)!.path).toBeNull();
  });

  it("costs the list no query for each row", async () => {
    const type = await pageType(nesting);
    const add = async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        const hub = await entryOf(type.id);
        const child = await entryOf(type.id);
        await call("PUT", `/admin/entries/${child.id}/parent`, { parentId: hub.id });
      }
    };
    await add(1);
    await listed(); // warm the caches
    const few = await countQueries(() => listed());
    await add(5);
    const many = await countQueries(() => listed());
    expect(many).toEqual(few);
  });
});
