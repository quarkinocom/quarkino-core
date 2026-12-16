import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({ transactionalEmailQueue: { add: vi.fn() } }));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { defineDashboardWidget } = await import("../../src/services/dashboard/widgets/define.js");
const { addTestWidgets, removeTestWidgets } =
  await import("../../src/services/dashboard/widgets/registry.js");
const { bootstrapInstance } = await import("../../src/data/bootstrap/bootstrap.js");
const { STARTER_LAYOUT } = await import("../../src/services/dashboard/starter-layout.js");
import type { WidgetData } from "../../src/services/dashboard/widgets/types.js";

// One always-failing widget (capability null so any admin can place it) proves
// the dashboard degrades soft — one bad resolver must not 500 the whole board.
const TEST_KEYS = ["t_ok.tile", "t_fail.tile"];

describe("admin dashboard endpoints (M19 T19.4)", () => {
  let app: FastifyInstance;
  let superCookie: string;
  let fulfilCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    addTestWidgets([
      defineDashboardWidget({
        key: "t_ok.tile",
        title: "OK tile",
        icon: "square",
        category: "system",
        capability: null,
        kind: "stat",
        sizes: ["S", "M"],
        configurable: false,
        resolve: async (): Promise<WidgetData> => ({ kind: "stat", value: 42 }),
      }),
      defineDashboardWidget({
        key: "t_fail.tile",
        title: "Failing tile",
        icon: "alert",
        category: "system",
        capability: null,
        kind: "stat",
        sizes: ["S"],
        configurable: false,
        resolve: async (): Promise<WidgetData> => {
          throw new Error("boom");
        },
      }),
    ]);
  });
  afterAll(async () => {
    removeTestWidgets(TEST_KEYS);
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const su = await prisma.user.create({
      data: { email: "super@x.com", role: "ADMIN" },
    });
    await giveSystemRole(su.id, "super_admin");
    const ful = await prisma.user.create({
      data: { email: "ful@x.com", role: "ADMIN" },
    });
    await giveSystemRole(ful.id, "fulfillment");
    superCookie = `access_token=${app.jwt.sign({ userId: su.id })}`;
    fulfilCookie = `access_token=${app.jwt.sign({ userId: ful.id })}`;
  });

  it("catalog is capability-filtered per role", async () => {
    const asSuper = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets",
      headers: { cookie: superCookie },
    });
    expect(asSuper.statusCode).toBe(200);
    const superKeys = asSuper.json().widgets.map((w: { key: string }) => w.key);
    expect(superKeys).toContain("users.signups"); // needs users:manage
    expect(superKeys).toContain("security.my_account"); // needs nothing

    const asFul = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets",
      headers: { cookie: fulfilCookie },
    });
    const fulKeys = asFul.json().widgets.map((w: { key: string }) => w.key);
    // FULFILLMENT lacks users:manage → the users widgets are hidden entirely.
    expect(fulKeys).not.toContain("users.signups");
    expect(fulKeys).toContain("security.my_account");
  });

  it("composes the dashboard and degrades a failing widget soft (never 500)", async () => {
    await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: superCookie },
      payload: {
        widgets: [
          { widgetKey: "t_ok.tile", size: "M" },
          { widgetKey: "t_fail.tile", size: "S" },
        ],
      },
    });

    const res = await app.inject({
      method: "GET",
      url: "/admin/dashboard?refresh=hard",
      headers: { cookie: superCookie },
    });
    expect(res.statusCode).toBe(200);
    const widgets = res.json().widgets as { key: string; error: boolean; data: unknown }[];
    const ok = widgets.find((w) => w.key === "t_ok.tile")!;
    const fail = widgets.find((w) => w.key === "t_fail.tile")!;
    expect(ok.error).toBe(false);
    expect(ok.data).toMatchObject({ kind: "stat", value: 42 });
    expect(fail.error).toBe(true); // degraded, but the response is still 200
    expect(fail.data).toBeNull();
    // Redis-absent degrade: a fresh resolve reports not-stale.
    // Every row reports whether it degraded — `error` is the field the payload
    // actually carries; the old cast named a `stale` that is not on it.
    expect(widgets.every((w) => typeof w.error === "boolean")).toBe(true);
  });

  it("saves a layout and reflects it on the next GET", async () => {
    const save = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: superCookie },
      payload: {
        widgets: [
          { widgetKey: "security.my_account", size: "M", title: "My security", color: "#22aa66" },
          { widgetKey: "t_ok.tile", size: "S" },
        ],
      },
    });
    expect(save.statusCode).toBe(200);
    expect(save.json().widgets.map((w: { key: string }) => w.key)).toEqual([
      "security.my_account",
      "t_ok.tile",
    ]);

    const get = await app.inject({
      method: "GET",
      url: "/admin/dashboard?refresh=hard",
      headers: { cookie: superCookie },
    });
    const widgets = get.json().widgets as { key: string; title: string; color: string | null }[];
    expect(widgets.map((w) => w.key)).toEqual(["security.my_account", "t_ok.tile"]);
    expect(widgets[0]).toMatchObject({ title: "My security", color: "#22aa66" });
  });

  it("rejects an invalid save — forbidden (403) and unknown (422)", async () => {
    // FULFILLMENT cannot add a users:manage widget.
    const forbidden = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: fulfilCookie },
      payload: { widgets: [{ widgetKey: "users.signups", size: "M" }] },
    });
    expect(forbidden.statusCode).toBe(403);

    const unknown = await app.inject({
      method: "PUT",
      url: "/admin/dashboard/layout",
      headers: { cookie: superCookie },
      payload: { widgets: [{ widgetKey: "nope.widget", size: "M" }] },
    });
    // 422 naming `widgets` since #932 — the body named the key; the path
    // read below still answers 404, which is the other side of the split.
    expect(unknown.statusCode).toBe(422);
  });

  it("resolves a single widget; unknown → 404, forbidden → 403", async () => {
    const ok = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets/t_ok.tile?refresh=hard",
      headers: { cookie: superCookie },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ key: "t_ok.tile", error: false });

    const unknown = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets/nope.widget",
      headers: { cookie: superCookie },
    });
    expect(unknown.statusCode).toBe(404);

    const forbidden = await app.inject({
      method: "GET",
      url: "/admin/dashboard/widgets/users.signups?refresh=hard",
      headers: { cookie: fulfilCookie },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("requires an authenticated admin (401 without a cookie), private cache-control", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/admin/dashboard" });
    expect(noAuth.statusCode).toBe(401);

    const res = await app.inject({
      method: "GET",
      url: "/admin/dashboard",
      headers: { cookie: superCookie },
    });
    expect(res.headers["cache-control"]).toContain("private");
  });

  it("seeds a starter layout idempotently (re-run does not duplicate)", async () => {
    // Bootstrap gives the owner the layout since M71 T71.6, so that is the path
    // asserted: once, and not again when bootstrap runs a second time.
    const owner = { owner: { email: "seedme@x.com" } };
    const first = await bootstrapInstance(prisma, owner, { modules: "all" });
    expect(first.alreadyBootstrapped).toBe(false);
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: "seedme@x.com" } });
    const laidOut = await prisma.dashboardWidget.count({ where: { adminId: admin.id } });
    expect(laidOut).toBe(STARTER_LAYOUT.length);
    await bootstrapInstance(prisma, owner, { modules: "all" }); // re-run: the layout is left untouched
    const second = await prisma.dashboardWidget.count({ where: { adminId: admin.id } });
    expect(second).toBe(laidOut);
  }, 60_000);
});
