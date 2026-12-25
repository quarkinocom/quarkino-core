import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import { composeFirstParty } from "../helpers/composition.js";
import { resolveMessage } from "../../src/i18n/message-catalog.js";
import { permissionsForCapabilities } from "../../src/services/authz/permission-resolver.js";
import { NothingComposedError } from "../../src/modules/composed.js";
import {
  assertNavCapabilities,
  defineNavBadge,
  defineNavGroup,
} from "../../src/services/admin-nav/define.js";
import {
  allowedItemKeys,
  allNavGroups,
  assertUniqueNavKeysForTests,
  filterNavFor,
  mayCreate,
} from "../../src/services/admin-nav/registry.js";
import type { NavGroupDefinition } from "../../src/services/admin-nav/types.js";

// T21.1 — the nav registry guards + the pure capability filter.

// The sidebar's groups are the units' (M76 T76.2): read with no app, they are
// composed here. Read before this, a lookup is refused by name (below).
const unComposedRead = (() => {
  try {
    return { groups: allNavGroups() };
  } catch (error) {
    return { error };
  }
})();
await composeFirstParty();

/** What a system role's holder is, as the sidebar reads them. */
function accessOf(role: string) {
  const capabilities = capabilitiesOfSystemRole(role);
  return {
    capabilities: new Set<string>(capabilities),
    grants: permissionsForCapabilities(capabilities as never),
    organizationId: "org_root",
  };
}
/** An operator holding these permissions and no capability. */
const holding = (...grants: string[]) => ({
  capabilities: new Set<string>(),
  grants,
  organizationId: "org_root",
});

const okGroup: NavGroupDefinition = {
  key: "sample",
  label: "Sample",
  icon: "box",
  order: 1,
  items: [{ key: "sample.item", label: "Item", icon: "box", path: "/x", capability: null }],
};

describe("admin nav registry (T21.1)", () => {
  describe("defineNavGroup guards", () => {
    it("accepts a well-formed group", () => {
      expect(() => defineNavGroup(okGroup)).not.toThrow();
    });

    it("rejects a bad group key / empty items", () => {
      expect(() => defineNavGroup({ ...okGroup, key: "Bad Key" })).toThrow(/snake_case/);
      expect(() => defineNavGroup({ ...okGroup, items: [] })).toThrow(/must declare an item/);
    });

    it("rejects a bad item key / non-absolute path", () => {
      expect(() =>
        defineNavGroup({ ...okGroup, items: [{ ...okGroup.items[0]!, key: "flat" }] }),
      ).toThrow(/dotted snake_case/);
      expect(() =>
        defineNavGroup({ ...okGroup, items: [{ ...okGroup.items[0]!, path: "x" }] }),
      ).toThrow(/must start with/);
    });

    it("rejects a capability that is not one: neither the core's nor a module's shape", () => {
      expect(() =>
        defineNavGroup({
          ...okGroup,
          // @ts-expect-error — intentionally invalid capability
          items: [{ ...okGroup.items[0]!, capability: "nope" }],
        }),
      ).toThrow(/unknown capability/);
    });

    // M80 T80.14: an item may be guarded by a module's own capability, which
    // only the composition knows. A well-formed one passes here and is held
    // there: by a capability no composed unit declares, the item is refused.
    it("leaves a module's capability to the composition, which refuses one nobody declares", () => {
      const group = defineNavGroup({
        ...okGroup,
        // @ts-expect-error — a module's capability is branded by `defineCapability`
        items: [{ ...okGroup.items[0]!, capability: "probes:manage" }],
      });
      expect(() => assertNavCapabilities([group], new Set(["probes:manage"]))).not.toThrow();
      expect(() => assertNavCapabilities([group], new Set())).toThrow(
        /guarded by "probes:manage", a capability no unit composed here declares/,
      );
    });

    // M76 T76.2: a badge brings its own count, so there is no list of known
    // badges to be absent from. What is refused is a badge the sidebar could
    // not cache or call.
    it("rejects a badge with a malformed key, or with nothing to count", () => {
      const count = () => Promise.resolve(1);
      expect(() => defineNavBadge({ key: "flat", count })).toThrow(/dotted snake_case/);
      expect(() =>
        defineNavGroup({
          ...okGroup,
          items: [{ ...okGroup.items[0]!, badge: { key: "Sample.Count", count } }],
        }),
      ).toThrow(/Nav item "sample.item" badge key must be dotted snake_case/);
      expect(() =>
        defineNavGroup({
          ...okGroup,
          // @ts-expect-error — intentionally a badge with no count
          items: [{ ...okGroup.items[0]!, badge: { key: "sample.count" } }],
        }),
      ).toThrow(/badge "sample.count" needs a count/);
    });

    it("accepts a badge from outside the core, which no list names", () => {
      const badge = defineNavBadge({ key: "sample.count", count: () => Promise.resolve(3) });
      const group = defineNavGroup({ ...okGroup, items: [{ ...okGroup.items[0]!, badge }] });
      expect(group.items[0]!.badge).toBe(badge);
    });
  });

  describe("assertUniqueNavKeys", () => {
    it("throws on a duplicate item key across groups", () => {
      const dup: NavGroupDefinition = { ...okGroup, key: "other", order: 2 };
      expect(() => assertUniqueNavKeysForTests([okGroup, dup])).toThrow(/Duplicate nav item key/);
    });
    it("throws on a duplicate group key", () => {
      expect(() => assertUniqueNavKeysForTests([okGroup, { ...okGroup }])).toThrow(
        /Duplicate nav group key/,
      );
    });

    // One key is one count: the sidebar resolves and caches each key once.
    it("lets two items share one badge, and refuses two badges under one key", () => {
      const shared = defineNavBadge({ key: "sample.count", count: () => Promise.resolve(1) });
      const item = (key: string, badge = shared) => ({ ...okGroup.items[0]!, key, badge });
      const one = { ...okGroup, items: [item("sample.a"), item("sample.b")] };
      expect(() => assertUniqueNavKeysForTests([one])).not.toThrow();

      const twin = defineNavBadge({ key: "sample.count", count: () => Promise.resolve(2) });
      const two = { ...okGroup, items: [item("sample.a"), item("sample.b", twin)] };
      expect(() => assertUniqueNavKeysForTests([two])).toThrow(
        /Nav badge "sample.count" is two badges: "sample.a" and "sample.b"/,
      );
    });
  });

  describe("where nothing is composed (M76 T76.2)", () => {
    it("refuses a read by name rather than answer with a list the kernel keeps", () => {
      expect(unComposedRead).toEqual({ error: expect.any(NothingComposedError) });
      expect(String((unComposedRead as { error: Error }).error.message)).toContain('"navGroups"');
    });
  });

  describe("filterNavFor", () => {
    it("SUPER_ADMIN sees every group and item", () => {
      const groups = filterNavFor(accessOf("super_admin"));
      const keys = groups.flatMap((g) => g.items.map((i) => i.key));
      expect(groups.map((g) => g.key)).toEqual([
        "overview",
        "content",
        "commerce",
        "engagement",
        "people",
        "data",
        "system",
      ]);
      expect(keys).toContain("people.users");
      expect(keys).toContain("system.settings");
    });

    it("FULFILLMENT sees overview, commerce and its data (empty groups dropped)", () => {
      const groups = filterNavFor(accessOf("fulfillment"));
      expect(groups.map((g) => g.key)).toEqual(["overview", "commerce", "data"]);
      const keys = groups.flatMap((g) => g.items.map((i) => i.key));
      expect(keys).toContain("commerce.orders");
      expect(keys).not.toContain("people.users");
      expect(keys).not.toContain("content.entries");
    });

    it("a null-capability item (dashboard) shows for every role", () => {
      for (const role of ["EDITOR", "FULFILLMENT", "SUPPORT"] as const) {
        const groups = filterNavFor(accessOf(role.toLowerCase()));
        expect(groups.flatMap((g) => g.items.map((i) => i.key))).toContain("overview.dashboard");
      }
    });

    // Pinned when each module's group moved into its own unit's file (M76
    // T76.2): the split must carry every badge, and dropping one is otherwise
    // silent, since a missing badge renders as an item without a number.
    it("the core's items carry the badges they did, each counted by its item's unit", () => {
      const badged = allNavGroups()
        .flatMap((group) => group.items)
        .filter((item) => item.badge)
        .map((item) => [item.key, item.badge!.key]);
      expect(Object.fromEntries(badged)).toEqual({
        "commerce.orders": "orders.pending",
        "engagement.leads": "leads.unread",
        "engagement.cases": "cases.open",
        "engagement.case_documents": "cases.pending_docs",
        "engagement.ugc": "ugc.pending",
        "engagement.ugc_reported": "ugc.reported",
        "system.notifications": "notifications.failed",
      });
    });

    it("groups are ordered and items within a group are ordered", () => {
      const content = allNavGroups().find((g) => g.key === "content")!;
      const orders = content.items.map((i) => i.order ?? 0);
      expect(orders).toEqual([...orders].sort((a, b) => a - b));
    });
  });

  // #1465 A2 — the item is judged by the permission its screen's read asks for.
  describe("what an item asks for", () => {
    it("shows a read-only holder the screen, and does not offer them its form", () => {
      const reader = holding("coupons.list");
      const items = filterNavFor(reader).flatMap((g) => g.items);
      expect(items.map((i) => i.key)).toContain("commerce.coupons");
      expect(items.filter((i) => mayCreate(i, reader)).map((i) => i.key)).toEqual([]);
      const writer = holding("coupons.list", "coupons.create");
      expect(
        filterNavFor(writer)
          .flatMap((g) => g.items)
          .filter((i) => mayCreate(i, writer))
          .map((i) => i.key),
      ).toEqual(["commerce.coupons", "commerce.campaigns"]);
    });

    it("shows nothing but the dashboard to an operator who holds nothing", () => {
      expect([...allowedItemKeys(holding())]).toEqual(["overview.dashboard"]);
    });

    it("shows a screen over a registry to whoever one of its things is for", () => {
      const keys = [...allowedItemKeys(accessOf("fulfillment"))];
      expect(keys).toContain("data.reports");
      expect(keys).not.toContain("data.export_destinations");
    });

    it("holds every condition an item states, not one of them", () => {
      const item = allNavGroups()
        .flatMap((g) => g.items)
        .find((i) => i.key === "system.instance")!;
      expect(item.capability).toBe("instance:manage");
      expect(allowedItemKeys(accessOf("super_admin")).has("system.instance")).toBe(false);
      expect(allowedItemKeys(accessOf("developer")).has("system.instance")).toBe(true);
    });

    it("refuses a permission that is not one", () => {
      const item = { ...okGroup.items[0]!, permission: "nothing.list" };
      expect(() => defineNavGroup({ ...okGroup, items: [item] })).toThrow(/unknown permission/);
      const create = { ...okGroup.items[0]!, creatable: true, createPermission: "orders.fly" };
      expect(() => defineNavGroup({ ...okGroup, items: [create] })).toThrow(/unknown permission/);
    });

    // A permission spelt right and guarding no read would hide a screen from
    // the people who may open it, or offer it to people the read refuses.
    it("names a permission some admin read asks for", () => {
      const spec = JSON.parse(readFileSync("docs/endpoints/openapi.json", "utf8")) as {
        paths: Record<string, { get?: { "x-permission"?: string } }>;
      };
      const asked = new Set(
        Object.entries(spec.paths)
          .filter(([path]) => path.startsWith("/admin/"))
          .flatMap(([, item]) => item.get?.["x-permission"] ?? []),
      );
      const named = allNavGroups()
        .flatMap((g) => g.items)
        .flatMap((i) => [i.permission ?? []].flat().map((p) => `${i.key} ${p}`));
      expect(named.length).toBeGreaterThan(40);
      expect(named.filter((each) => !asked.has(each.split(" ")[1]!))).toEqual([]);
    });
  });

  describe("labels", () => {
    it("has an English and a Persian message for every group and item", () => {
      const entries = allNavGroups().flatMap((g) => [g, ...g.items]);
      const missing = entries.filter((each) => {
        if (!each.labelKey) return true;
        const fa = resolveMessage(each.labelKey, "fa", { fallback: "" });
        return (
          resolveMessage(each.labelKey, "en", { fallback: "" }) !== each.label ||
          !/[\u0600-\u06FF]/.test(fa)
        );
      });
      expect(missing.map((each) => each.key)).toEqual([]);
    });
  });

  describe("allowedItemKeys (fail-closed set)", () => {
    it("excludes items an EDITOR can't reach", () => {
      const keys = allowedItemKeys(accessOf("editor"));
      expect(keys.has("content.entries")).toBe(true);
      expect(keys.has("people.users")).toBe(false);
      expect(keys.has("commerce.orders")).toBe(false);
    });
  });
});
