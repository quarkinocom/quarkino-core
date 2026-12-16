import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
const mockNotify = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => mockNotify);
// Read flags live so a toggle takes effect immediately in-test.
vi.mock("../../src/lib/cache/feature-flags-cache.js", () => ({
  getCachedFeatureStates: async () => null,
  setCachedFeatureStates: async () => {},
  bustFeatureStatesCache: async () => {},
  FEATURE_FLAGS_TTL_SECONDS: 30,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

describe("white-label feature gating (M23 T23.4)", () => {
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

  const setFlag = (key: string, enabled: boolean) =>
    prisma.featureFlag.upsert({ where: { key }, update: { enabled }, create: { key, enabled } });

  async function superAdmin() {
    const u = await prisma.user.create({
      data: {
        email: `s-${Math.random().toString(36).slice(2)}@x.com`,
        role: "ADMIN",
      },
    });
    await giveSystemRole(u.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: u.id })}`;
  }

  it("404s a disabled feature's public route, and restores it on re-enable", async () => {
    // search is enabled by default → 200
    expect((await app.inject({ method: "GET", url: "/search?q=test" })).statusCode).toBe(200);
    await setFlag("search", false);
    expect((await app.inject({ method: "GET", url: "/search?q=test" })).statusCode).toBe(404);
    await setFlag("search", true);
    expect((await app.inject({ method: "GET", url: "/search?q=test" })).statusCode).toBe(200);
  });

  it("makes a disabled feature vanish from every surface (cases)", async () => {
    const cookie = await superAdmin();
    // baseline: cases reachable + present
    expect(
      (await app.inject({ method: "GET", url: "/admin/cases", headers: { cookie } })).statusCode,
    ).toBe(200);

    await setFlag("cases", false);

    // public + customer + admin routes all 404
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/cases/track",
          payload: { trackingCode: "x", email: "a@b.c" },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: "/admin/cases", headers: { cookie } })).statusCode,
    ).toBe(404);

    // gone from the nav
    const nav = await app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });
    const navKeys = (nav.json().groups as { items: { key: string }[] }[]).flatMap((g) =>
      g.items.map((i) => i.key),
    );
    expect(navKeys).not.toContain("engagement.cases");
    expect(navKeys).not.toContain("engagement.case_documents");

    // gone from admin search
    const search = await app.inject({
      method: "GET",
      url: "/admin/search?q=abc",
      headers: { cookie },
    });
    expect(
      (search.json().groups as { provider: string }[]).some((g) => g.provider === "cases"),
    ).toBe(false);

    // gone from the dashboard widget catalog
    const widgets = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets",
      headers: { cookie },
    });
    expect(
      (widgets.json().widgets as { key: string }[]).some((w) => w.key.startsWith("cases.")),
    ).toBe(false);

    // gone from bulk actions (list empty + run refused)
    const actions = await app.inject({
      method: "GET",
      url: "/admin/bulk/cases/actions",
      headers: { cookie },
    });
    expect((actions.json().actions as unknown[]).length).toBe(0);
    const run = await app.inject({
      method: "POST",
      url: "/admin/bulk/cases",
      headers: { cookie },
      payload: { action: "set_status", ids: ["x"], params: { status: "approved" } },
    });
    expect(run.statusCode).toBe(400);

    // re-enable → the admin route + nav come back
    await setFlag("cases", true);
    expect(
      (await app.inject({ method: "GET", url: "/admin/cases", headers: { cookie } })).statusCode,
    ).toBe(200);
    const nav2 = await app.inject({ method: "GET", url: "/admin/navigation", headers: { cookie } });
    const navKeys2 = (nav2.json().groups as { items: { key: string }[] }[]).flatMap((g) =>
      g.items.map((i) => i.key),
    );
    expect(navKeys2).toContain("engagement.cases");
  });

  it("never gates a core feature (settings answers even with a stray disable row)", async () => {
    // settings is core → its route is never wrapped, so a stray flag can't 404 it
    await setFlag("settings", false);
    expect((await app.inject({ method: "GET", url: "/settings" })).statusCode).toBe(200);
  });
});
