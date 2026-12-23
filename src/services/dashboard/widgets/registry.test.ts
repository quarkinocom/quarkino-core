import { describe, expect, it } from "vitest";
import { CAPABILITIES } from "../../authz/capabilities.js";
import { DEFAULT_WIDGET_CACHE_TTL, defineDashboardWidget, effectiveCacheTtl } from "./define.js";
import {
  allWidgets,
  buildRegistryForTests,
  filterWidgetsForCapabilities,
  toCatalogItem,
  widgetFeatureOn,
} from "./registry.js";
import { hasFeature } from "../../features/registry.js";
import type { DashboardWidgetDefinition, WidgetData } from "./types.js";
import { composeFirstParty } from "../../../../test/helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

const stat = async (): Promise<WidgetData> => ({ kind: "stat", value: 1 });

function stub(overrides: Partial<DashboardWidgetDefinition> = {}): DashboardWidgetDefinition {
  return defineDashboardWidget({
    key: "test.widget",
    title: "Test",
    icon: "square",
    category: "system",
    capability: null,
    kind: "stat",
    sizes: ["S", "M"],
    configurable: false,
    resolve: stat,
    ...overrides,
  });
}

describe("dashboard widget registry (M19 T19.1)", () => {
  it("validates the key shape (dotted snake_case)", () => {
    expect(() => stub({ key: "NotDotted" })).toThrow(/dotted snake_case/);
    expect(() => stub({ key: "users.signups" })).not.toThrow();
  });

  it("requires a title, an icon, and at least one size", () => {
    expect(() => stub({ title: "  " })).toThrow(/title/);
    expect(() => stub({ icon: "" })).toThrow(/icon/);
    expect(() => stub({ sizes: [] })).toThrow(/at least one size/);
  });

  it("returns a frozen definition whose default size is the first entry", () => {
    const def = stub({ sizes: ["M", "L", "XL"] });
    expect(Object.isFrozen(def)).toBe(true);
    expect(toCatalogItem(def, "en").defaultSize).toBe("M");
  });

  it("rejects a category outside the vocabulary, since the catalogue orders by it (M76 D76.4)", () => {
    expect(() =>
      stub({ category: "misc" as unknown as DashboardWidgetDefinition["category"] }),
    ).toThrow(/unknown category: "misc"/);
  });

  it("answers by category in the vocabulary's order, then in the order composed", () => {
    const registry = buildRegistryForTests([
      stub({ key: "t.ugc", category: "ugc" }),
      stub({ key: "t.users_b", category: "users" }),
      stub({ key: "t.sales", category: "sales" }),
      stub({ key: "t.users_a", category: "users" }),
    ]);
    expect([...registry.keys()]).toEqual(["t.users_b", "t.users_a", "t.sales", "t.ugc"]);
  });

  it("rejects an unknown capability at definition time", () => {
    expect(() =>
      stub({ capability: "shop:manage" as unknown as (typeof CAPABILITIES)[number] }),
    ).toThrow(/unknown capability/);
  });

  it("ties the widget-specific config layer to `configurable`", () => {
    // configurable but no schema → throws
    expect(() => stub({ configurable: true })).toThrow(/configSchema/);
    // not configurable but declares config → throws
    expect(() =>
      stub({
        configurable: false,
        defaultConfig: { role: "all" },
      }),
    ).toThrow(/not configurable/);
    // configurable with a schema → ok
    expect(() =>
      stub({
        configurable: true,
        configSchema: {
          type: "object",
          properties: {
            role: { type: "string", enum: ["ADMIN", "CUSTOMER", "all"], default: "all" },
          },
          additionalProperties: false,
        },
        defaultConfig: { role: "all" },
      }),
    ).not.toThrow();
  });

  it("resolves the effective cache TTL (declared or the global default)", () => {
    expect(effectiveCacheTtl(stub())).toBe(DEFAULT_WIDGET_CACHE_TTL);
    expect(effectiveCacheTtl(stub({ cacheTtlSeconds: 600 }))).toBe(600);
    expect(() => stub({ cacheTtlSeconds: 0 })).toThrow(/positive/);
  });

  it("throws on a duplicate key (no silent overwrite)", () => {
    const one = stub({ key: "dup.widget" });
    const two = stub({ key: "dup.widget", title: "Two" });
    expect(() => buildRegistryForTests([one, two])).toThrow(/Duplicate dashboard widget key/);
  });

  it("rejects a bad capability at registry-build time too (renamed-cap guard)", () => {
    const bad = { ...stub(), capability: "gone:cap" } as unknown as DashboardWidgetDefinition;
    expect(() => buildRegistryForTests([bad])).toThrow(/unknown capability/);
  });

  it("filters the catalog by the admin's capabilities", () => {
    const map = buildRegistryForTests([
      stub({ key: "open.widget", capability: null }),
      stub({ key: "orders.widget", capability: "orders:manage" }),
      stub({ key: "users.widget", capability: "users:manage" }),
    ]);
    const defs = [...map.values()];
    const forAdmin = (caps: (typeof CAPABILITIES)[number][]) =>
      filterWidgetsForCapabilities(defs, caps).map((d) => d.key);

    // A SUPPORT-like admin with no shop/users access only sees the open widget.
    expect(forAdmin([])).toEqual(["open.widget"]);
    // With orders:manage they also see the orders widget, never the users one.
    expect(forAdmin(["orders:manage"])).toEqual(["open.widget", "orders.widget"]);
    // A SUPER_ADMIN (all caps) sees everything.
    expect(forAdmin([...CAPABILITIES])).toEqual(["open.widget", "orders.widget", "users.widget"]);
  });

  it("a widget exists only while its feature is on (#807)", () => {
    expect(widgetFeatureOn(stub({ feature: undefined }), { cases: false })).toBe(true);
    expect(widgetFeatureOn(stub({ feature: "cases" }), { cases: true })).toBe(true);
    expect(widgetFeatureOn(stub({ feature: "cases" }), { cases: false })).toBe(false);
  });

  it("every widget's feature is a feature the instance knows (#807)", () => {
    // `widgetFeatureOn` reads a MISSING key as on — the flag map carries every
    // registered feature, so only a typo is missing, and a typo would leave its
    // widget ungated for good while looking gated in the source.
    const unknown = allWidgets()
      .filter((def) => def.feature !== undefined && !hasFeature(def.feature))
      .map((def) => `${def.key} → ${def.feature}`);
    expect(unknown).toEqual([]);
  });

  it("exposes only metadata in the catalog DTO (never the resolver or a query)", () => {
    const item = toCatalogItem(stub({ key: "meta.only" }), "en");
    expect(item).not.toHaveProperty("resolve");
    expect(Object.values<unknown>({ ...item })).not.toContain(stat);
  });

  it("registers real widgets with unique keys + valid capabilities", () => {
    const keys = allWidgets().map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length); // no duplicates across batches
    for (const def of allWidgets()) {
      if (def.capability !== null) expect(CAPABILITIES).toContain(def.capability);
    }
    // The Users & Security batch (T19.3) is registered.
    expect(keys).toEqual(
      expect.arrayContaining(["users.signups", "users.count", "security.my_account"]),
    );
  });
});
