import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("admin feature management /admin/features (M23 T23.3)", () => {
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

  async function admin(adminRole: "SUPER_ADMIN" | "EDITOR") {
    const u = await prisma.user.create({
      data: {
        email: `${adminRole}-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, (adminRole ?? "SUPER_ADMIN").toLowerCase());
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }
  const patch = (cookie: string, key: string, enabled: boolean) =>
    app.inject({
      method: "PATCH",
      url: `/admin/features/${key}`,
      headers: { cookie },
      payload: { enabled },
    });

  it("lists the catalog with live state + dependents (SUPER_ADMIN only)", async () => {
    const cookie = await admin("SUPER_ADMIN");
    const res = await app.inject({ method: "GET", url: "/admin/features", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const byKey = new Map(
      (res.json().features as { key: string; dependents?: string[] }[]).map((f) => [f.key, f]),
    );
    expect(byKey.get("content")).toMatchObject({ core: true, enabled: true });
    expect(byKey.get("catalog")).toMatchObject({ core: false, enabled: true });
    expect(byKey.get("cases")).toMatchObject({ enabled: true, dependsOn: ["forms"] });
    expect([...(byKey.get("catalog")?.dependents ?? [])].sort()).toEqual([
      "cart",
      "checkout",
      "coupons",
    ]);
  });

  it("denies a non-features:manage admin on every route (403)", async () => {
    const editor = await admin("EDITOR");
    expect(
      (await app.inject({ method: "GET", url: "/admin/features", headers: { cookie: editor } }))
        .statusCode,
    ).toBe(403);
    expect((await patch(editor, "catalog", true)).statusCode).toBe(403);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/admin/features",
          headers: { cookie: editor },
          payload: { features: { catalog: true } },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("toggles with dependency + core guards", async () => {
    const cookie = await admin("SUPER_ADMIN");
    expect((await patch(cookie, "newsletter", false)).statusCode).toBe(200); // clean leaf toggle
    expect((await patch(cookie, "cart", false)).statusCode).toBe(409); // active dependents (checkout/coupons)
    expect((await patch(cookie, "content", false)).statusCode).toBe(409); // core
    expect((await patch(cookie, "ghost", true)).statusCode).toBe(404); // unknown
    // toggling fires the ops event
    expect(mockNotify.notify).toHaveBeenCalledWith(
      "admin.feature_toggled",
      expect.objectContaining({ key: "newsletter" }),
      expect.anything(),
    );
  });

  it("bulk sets in dependency order with per-key partial success", async () => {
    const cookie = await admin("SUPER_ADMIN");
    const res = await app.inject({
      method: "PUT",
      url: "/admin/features",
      headers: { cookie },
      payload: { features: { newsletter: false, specs: false, content: false } },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().succeeded).toBe(2); // newsletter + specs
    expect(res.json().failed).toBe(1); // content (core)
    const persisted = await app.inject({
      method: "GET",
      url: "/admin/features",
      headers: { cookie },
    });
    const newsletter = (persisted.json().features as { key: string; enabled: boolean }[]).find(
      (f) => f.key === "newsletter",
    );
    expect(newsletter?.enabled).toBe(false);
  });
});
