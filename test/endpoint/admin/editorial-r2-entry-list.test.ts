import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** Entry list, round 2 of #14: F-382. */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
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
