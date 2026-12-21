import { describe, expect, it } from "vitest";
import { ENTITLEMENTS } from "../../src/services/membership/entitlement-registry.js";
import { entitlementListResponseSchema } from "../../src/models/membership/plan.schemas.js";

/**
 * F-644: the spec of the entitlement list names every surface the registry can
 * answer with. It named three of four, so a client generated from it rejected
 * the `fulfilment` ones.
 */
describe("the entitlement list's surfaces", () => {
  it("🔴 the response schema's enum covers every surface the registry uses", () => {
    const declared = new Set<string>(
      entitlementListResponseSchema.properties.entitlements.items.properties.surface.enum,
    );
    const used = new Set(Object.values(ENTITLEMENTS).map((definition) => definition.surface));
    expect(used.size).toBeGreaterThan(3);
    expect([...used].filter((surface) => !declared.has(surface))).toEqual([]);
  });
});
