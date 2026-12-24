import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../src/services/organization/constants.js";
import { capabilitiesOfSystemRole, giveSystemRole } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { defineDashboardWidget } from "../../src/services/dashboard/widgets/define.js";
import {
  addTestWidgets,
  removeTestWidgets,
} from "../../src/services/dashboard/widgets/registry.js";
import {
  defaultLayoutFor,
  getLayout,
  saveLayout,
  type ActingAdmin,
} from "../../src/services/dashboard/layout.service.js";
import type { WidgetData } from "../../src/services/dashboard/widgets/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const stat = async (): Promise<WidgetData> => ({ kind: "stat", value: 1 });

// Stub widgets across capabilities so we can exercise the layout service before
// the real batches (T19.3/T19.5/T19.6) register their own.
const TEST_KEYS = ["t_open.tile", "t_orders.tile", "t_users.count"];

beforeAll(() => {
  addTestWidgets([
    defineDashboardWidget({
      key: "t_open.tile",
      title: "Open tile",
      icon: "square",
      category: "system",
      capability: null,
      kind: "stat",
      sizes: ["S", "M"],
      configurable: false,
      resolve: stat,
    }),
    defineDashboardWidget({
      key: "t_orders.tile",
      title: "Orders tile",
      icon: "cart",
      category: "sales",
      capability: "orders:manage",
      kind: "stat",
      sizes: ["M", "L"],
      configurable: false,
      resolve: stat,
    }),
    defineDashboardWidget({
      key: "t_users.count",
      title: "User count",
      icon: "users",
      category: "users",
      capability: "users:manage",
      kind: "stat",
      sizes: ["S", "M"],
      configurable: true,
      configSchema: {
        type: "object",
        properties: {
          role: { type: "string", enum: ["ADMIN", "CUSTOMER", "all"], default: "all" },
        },
        additionalProperties: false,
      },
      defaultConfig: { role: "all" },
      resolve: stat,
    }),
  ]);
});

afterAll(() => removeTestWidgets(TEST_KEYS));

beforeEach(resetDatabase);

async function createAdmin(email: string, roleName: string | null): Promise<ActingAdmin> {
  const roleKey = (roleName ?? "SUPER_ADMIN").toLowerCase();
  const row = await prisma.user.create({ data: { email, role: "ADMIN" } });
  await giveSystemRole(row.id, roleKey);
  return {
    id: row.id,
    capabilities: new Set(capabilitiesOfSystemRole(roleKey)),
    organizationId: ROOT_ORGANIZATION_ID,
    grants: [],
  };
}

describe("dashboard layout service (M19 T19.2)", () => {
  it("persists a layout ordered and reads it back by sortOrder", async () => {
    const admin = await createAdmin("super@x.com", null); // null → SUPER_ADMIN (all caps)
    await saveLayout(admin, [
      { widgetKey: "t_orders.tile", size: "L" },
      { widgetKey: "t_open.tile", size: "S" },
    ]);

    const layout = await getLayout(admin);
    expect(layout.map((p) => p.definition.key)).toEqual(["t_orders.tile", "t_open.tile"]);
    expect(layout[0]?.size).toBe("L");
  });

  it("replaces the prior layout atomically (removed widgets disappear, no orphans)", async () => {
    const admin = await createAdmin("super2@x.com", null);
    await saveLayout(admin, [
      { widgetKey: "t_open.tile", size: "S" },
      { widgetKey: "t_orders.tile", size: "M" },
    ]);
    await saveLayout(admin, [{ widgetKey: "t_users.count", size: "M" }]);

    const layout = await getLayout(admin);
    expect(layout.map((p) => p.definition.key)).toEqual(["t_users.count"]);
    const rows = await prisma.dashboardWidget.findMany({ where: { adminId: admin.id } });
    expect(rows).toHaveLength(1);
  });

  it("merges widget-specific config over defaults and round-trips title/color", async () => {
    const admin = await createAdmin("super3@x.com", null);
    await saveLayout(admin, [
      {
        widgetKey: "t_users.count",
        size: "S",
        title: "My admins",
        color: "#3366ff",
        config: { role: "ADMIN" },
      },
    ]);
    const [placement] = await getLayout(admin);
    expect(placement?.title).toBe("My admins");
    expect(placement?.color).toBe("#3366ff");
    expect(placement?.config).toEqual({ role: "ADMIN" });
  });

  it("rejects an unknown widget key (422, #932)", async () => {
    // A key the caller NAMED in the body, so a field error rather than the bare
    // 400 it was. The same message key stays a 404 where a path addresses the
    // widget — `docs/api-contract-standards.md` §1.
    const admin = await createAdmin("super4@x.com", null);
    await expect(
      saveLayout(admin, [{ widgetKey: "nope.widget", size: "S" }]),
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it("rejects a widget the admin lacks the capability for (403)", async () => {
    // FULFILLMENT has orders:manage but NOT users:manage.
    const admin = await createAdmin("ful@x.com", "FULFILLMENT");
    await expect(
      saveLayout(admin, [{ widgetKey: "t_orders.tile", size: "M" }]),
    ).resolves.toBeTruthy();
    await expect(
      saveLayout(admin, [{ widgetKey: "t_users.count", size: "M" }]),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("rejects a bad size and a bad config (400)", async () => {
    const admin = await createAdmin("super5@x.com", null);
    await expect(
      saveLayout(admin, [{ widgetKey: "t_open.tile", size: "XL" }]),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      saveLayout(admin, [{ widgetKey: "t_users.count", size: "S", config: { role: "ROOT" } }]),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("rejects a duplicate widget in one save (400)", async () => {
    const admin = await createAdmin("super6@x.com", null);
    await expect(
      saveLayout(admin, [
        { widgetKey: "t_open.tile", size: "S" },
        { widgetKey: "t_open.tile", size: "M" },
      ]),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("keeps two admins' layouts independent", async () => {
    const a = await createAdmin("a@x.com", null);
    const b = await createAdmin("b@x.com", null);
    await saveLayout(a, [{ widgetKey: "t_open.tile", size: "S" }]);
    await saveLayout(b, [{ widgetKey: "t_orders.tile", size: "L" }]);
    expect((await getLayout(a)).map((p) => p.definition.key)).toEqual(["t_open.tile"]);
    expect((await getLayout(b)).map((p) => p.definition.key)).toEqual(["t_orders.tile"]);
  });

  it("defaultLayoutFor returns only widgets the role can see", async () => {
    // FULFILLMENT sees the open + orders tiles, never the users widget.
    // `{}` switches no feature off — the test widgets declare none anyway.
    const keys = defaultLayoutFor(
      {
        capabilities: new Set(capabilitiesOfSystemRole("fulfillment")),
        organizationId: ROOT_ORGANIZATION_ID,
        grants: [],
      },
      {},
    ).map((p) => p.definition.key);
    expect(keys).toContain("t_open.tile");
    expect(keys).toContain("t_orders.tile");
    expect(keys).not.toContain("t_users.count");
    // An admin with no saved layout falls back to that default.
    const admin = await createAdmin("ful2@x.com", "FULFILLMENT");
    const fallback = (await getLayout(admin)).map((p) => p.definition.key);
    expect(fallback).toContain("t_orders.tile");
    expect(fallback).not.toContain("t_users.count");
  });
});
