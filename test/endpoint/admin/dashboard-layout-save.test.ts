import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { bustFeatureStatesCache } = await import("../../../src/lib/cache/feature-flags-cache.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
// Feature rows and their cache outlive a file: the next one of this worker would read them.
afterAll(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await bustFeatureStatesCache();
});

const put = (cookie: string, widgets: unknown[]) =>
  app.inject({
    method: "PUT",
    url: "/admin/dashboard/layout",
    headers: { cookie },
    payload: { widgets },
  });
const read = (cookie: string) =>
  app.inject({ method: "GET", url: "/admin/dashboard/?refresh=hard", headers: { cookie } });

async function setFlag(key: string, enabled: boolean) {
  await prisma.featureFlag.upsert({
    where: { key },
    create: { key, enabled },
    update: { enabled },
  });
  await bustFeatureStatesCache();
}

describe("PUT /admin/dashboard/layout — F-315: an empty layout is kept as empty", () => {
  it("🔴 F-315: saving no tiles reads back no tiles, not the role's default", async () => {
    const admin = await asAdmin(app, ["users:manage"] as never);
    const first = await put(admin.cookie, []);
    expect(first.statusCode).toBe(200);
    expect(first.json().widgets).toEqual([]);

    const got = await read(admin.cookie);
    expect(got.statusCode).toBe(200);
    expect(got.json().widgets, "an empty save came back as the default layout").toEqual([]);
  });

  it("saving tiles after an empty save replaces the empty marker", async () => {
    const admin = await asAdmin(app, ["users:manage"] as never);
    await put(admin.cookie, []);
    const saved = await put(admin.cookie, [{ widgetKey: "security.my_account", size: "M" }]);
    expect(saved.json().widgets.map((w: { key: string }) => w.key)).toEqual([
      "security.my_account",
    ]);
    expect(
      await prisma.dashboardWidget.count({ where: { adminId: admin.id } }),
      "the empty marker must go when a tile is saved",
    ).toBe(1);
  });
});

describe("PUT /admin/dashboard/layout — F-316: a save keeps the tiles a feature hides", () => {
  it("🔴 F-316: a tile hidden by a feature that is off is back when the feature returns", async () => {
    const admin = await asAdmin(app, ["orders:manage"] as never);
    const saved = await put(admin.cookie, [
      { widgetKey: "security.my_account", size: "M" },
      { widgetKey: "sales.revenue", size: "M" },
    ]);
    expect(saved.statusCode).toBe(200);

    await setFlag("checkout", false);
    const hidden = await read(admin.cookie);
    expect(hidden.json().widgets.map((w: { key: string }) => w.key)).toEqual([
      "security.my_account",
    ]);

    // Operator re-saves while the tile is hidden (dropping nothing they can see).
    const resaved = await put(admin.cookie, [{ widgetKey: "security.my_account", size: "M" }]);
    expect(resaved.statusCode).toBe(200);

    await setFlag("checkout", true);
    const back = await read(admin.cookie);
    expect(
      back.json().widgets.map((w: { key: string }) => w.key),
      "the hidden tile's row was deleted by the save",
    ).toEqual(expect.arrayContaining(["security.my_account", "sales.revenue"]));
  });

  it("a tile the operator removes while its feature is on is gone", async () => {
    const admin = await asAdmin(app, ["orders:manage"] as never);
    await put(admin.cookie, [
      { widgetKey: "security.my_account", size: "M" },
      { widgetKey: "sales.revenue", size: "M" },
    ]);
    await put(admin.cookie, [{ widgetKey: "security.my_account", size: "M" }]);
    const rows = await prisma.dashboardWidget.findMany({ where: { adminId: admin.id } });
    expect(rows.map((r) => r.widgetKey)).toEqual(["security.my_account"]);
  });
});
