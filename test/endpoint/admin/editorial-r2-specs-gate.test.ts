import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/** The `specs` feature gates every spec call (issue #14: F-400). */
vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});

const { buildApp } = await import("../../../src/app.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");
const { pageType, entryOf } = await import("../../helpers/editorial-r2.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
});

describe("GET /content/{typeKey}/{slug}/specs — F-400: the specs feature gates it, the compare read and the admin routes", () => {
  it("🔴 F-400: with the feature off the four spec calls are 404; on, the sheet answers", async () => {
    const admin = await asAdmin(app);
    const type = await pageType();
    const entry = await entryOf(type.id, { status: "PUBLISHED", publishedAt: new Date() });
    const calls = () => [
      app.inject({ method: "GET", url: `/content/${type.key}/${entry.slug}/specs` }),
      app.inject({
        method: "GET",
        url: `/content/${type.key}/specs/compare?slugs=${entry.slug},${entry.slug}`,
      }),
      app.inject({
        method: "GET",
        url: `/admin/entries/${entry.id}/specs`,
        headers: { cookie: admin.cookie },
      }),
      app.inject({
        method: "PUT",
        url: `/admin/entries/${entry.id}/specs`,
        headers: { cookie: admin.cookie },
        payload: { values: {} },
      }),
    ];
    const before = await Promise.all(calls());
    expect(before.map((r) => r.statusCode)).not.toContain(404);

    const off = await app.inject({
      method: "PATCH",
      url: "/admin/features/specs",
      headers: { cookie: admin.cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode, off.body.slice(0, 200)).toBe(200);
    const after = await Promise.all(calls());
    expect(after.map((r) => r.statusCode)).toEqual([404, 404, 404, 404]);
  });
});
