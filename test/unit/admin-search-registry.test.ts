import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import { defineAdminSearchProvider } from "../../src/services/admin-search/define.js";
import {
  buildSearchRegistryForTests,
  providersForCapabilities,
} from "../../src/services/admin-search/registry.js";
import type { AdminSearchProviderDefinition } from "../../src/services/admin-search/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// T21.3 — the search-provider registry guards + the capability filter. The
// providers are the modules' (M76 D76.4), so the file composes them.
await composeFirstParty();

const ok: AdminSearchProviderDefinition = {
  key: "sample",
  label: "Sample",
  type: "sample",
  order: 10,
  capability: "users:manage",
  run: async () => [],
};

describe("admin search registry (T21.3)", () => {
  it("rejects a bad key / empty label / unknown capability", () => {
    expect(() => defineAdminSearchProvider({ ...ok, key: "Bad Key" })).toThrow(/snake_case/);
    expect(() => defineAdminSearchProvider({ ...ok, label: "  " })).toThrow(/needs a label/);
    expect(() =>
      // @ts-expect-error — intentionally invalid capability
      defineAdminSearchProvider({ ...ok, capability: "nope:manage" }),
    ).toThrow(/unknown capability/);
  });

  it("refuses a provider with no order, or one that is not a whole number from 0 (M76 D76.4)", () => {
    for (const order of [undefined, -1, 1.5, Number.NaN]) {
      expect(() =>
        defineAdminSearchProvider({ ...ok, order } as unknown as AdminSearchProviderDefinition),
      ).toThrow(/needs an order/);
    }
  });

  it("answers its groups by declared order, and two at one order in composition order", () => {
    const at = (key: string, order: number) => ({ ...ok, key, order });
    const registry = buildSearchRegistryForTests([
      at("c", 30),
      at("a", 10),
      at("b", 30),
      at("z", 0),
    ]);
    expect([...registry.keys()]).toEqual(["z", "a", "c", "b"]);
  });

  it("throws on a duplicate provider key", () => {
    expect(() => buildSearchRegistryForTests([ok, { ...ok }])).toThrow(/Duplicate/);
  });

  it("SUPER_ADMIN gets every provider", () => {
    const keys = providersForCapabilities(capabilitiesOfSystemRole("super_admin")).map(
      (p) => p.key,
    );
    expect(keys.sort()).toEqual(
      [
        "cases",
        "coupons",
        "entries",
        // #182 C13: the opt-in helpdesk's, composed in the first-party set.
        "helpdesk_conversations",
        "media",
        "orders",
        "settings",
        "site_fields",
        "spec_forms",
        "submissions",
        "terms",
        "ugc",
        "users",
      ].sort(),
    );
  });

  it("EDITOR gets only content-tier providers (no users/orders/coupons/submissions)", () => {
    const keys = providersForCapabilities(capabilitiesOfSystemRole("editor")).map((p) => p.key);
    expect(keys.sort()).toEqual(["entries", "media", "site_fields", "spec_forms", "terms"].sort());
    expect(keys).not.toContain("users");
    expect(keys).not.toContain("orders");
  });
});
