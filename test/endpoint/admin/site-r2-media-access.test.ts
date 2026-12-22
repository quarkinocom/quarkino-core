import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const gone = { delete: async () => undefined };
  return { ...actual, storageForTarget: () => gone, getMediaStorage: () => gone };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");

describe("GET /admin/search — F-408: the route's own permission, for search and for bulk media", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("🔴 F-408: a reader who may list the library finds files in the panel search", async () => {
    const id = await anAssetIn("org_root");
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id } });
    const reader = await asAdminWithCapability(app, ["media:read"]);
    const res = await app.inject({
      method: "GET",
      url: `/admin/search?q=${asset.originalName.slice(0, 8)}`,
      headers: { cookie: reader.cookie },
    });
    expect(res.statusCode).toBe(200);
    const groups = res.json().groups as { provider: string }[];
    expect(groups.map((g) => g.provider)).toContain("media");
  });

  it("🔴 F-408: a writer who may delete one by one may delete a selection", async () => {
    const id = await anAssetIn("org_root", "RAW");
    const writer = await asAdminWithCapability(app, ["media:author"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/media",
      headers: { cookie: writer.cookie },
      payload: { action: "delete", ids: [id] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().succeeded).toBe(1);
    expect(await prisma.asset.count({ where: { id } })).toBe(0);
  });

  it("a reader may not bulk delete: the batch asks for what the single route asks for", async () => {
    const id = await anAssetIn("org_root", "RAW");
    const reader = await asAdminWithCapability(app, ["media:read"]);
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/media",
      headers: { cookie: reader.cookie },
      payload: { action: "delete", ids: [id] },
    });
    expect(res.statusCode).toBe(403);
    expect(await prisma.asset.count({ where: { id } })).toBe(1);
  });

  it("someone with no media grant still gets neither", async () => {
    const other = await asAdminWithCapability(app, ["orders:manage"]);
    const res = await app.inject({
      method: "GET",
      url: "/admin/search?q=anything",
      headers: { cookie: other.cookie },
    });
    expect((res.json().groups as { provider: string }[]).map((g) => g.provider)).not.toContain(
      "media",
    );
  });
});
