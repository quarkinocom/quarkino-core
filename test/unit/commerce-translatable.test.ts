import { describe, expect, it } from "vitest";
import {
  entityCoverageTypes,
  entitySource,
  isTranslatable,
  translatableFields,
} from "../../src/services/i18n/translatable-registry.js";
import { composeFirstParty } from "../helpers/composition.js";

// The translatable types are the units' (M76 T76.2): this file reads them with no app.
await composeFirstParty();

/**
 * M29 T29.18(d) — the commerce label surfaces added to the M28 translatable
 * registry. Each must be BOTH a registry entry (so the name is authorable +
 * validated) AND a mapped coverage source (so /admin/i18n/coverage reports it),
 * guarded by the capability that owns the model's CRUD.
 *
 * Four were added and one is left: `customerGroup`, `priceList` and `campaign`
 * — with `shippingZone`, `taxClass` and `taxZone` — left the registry with
 * #1101, because nothing read them. The departure test holds that in both
 * places, so a half-restored type cannot come back through either door.
 *
 * `campaign` came back with #1118, and only as its BADGE: the copy a customer
 * reads beside a discounted price, which `catalog/campaign-badge.ts` reads. Its
 * name is still the operator's own label, read by nobody else.
 */
describe("commerce translatable registrations (T29.18d)", () => {
  const expected = {
    orderState: "orders:manage",
  } as const;
  const departed = ["shippingZone", "taxClass", "taxZone", "customerGroup", "priceList"];

  it("registers each type's name as translatable", () => {
    for (const type of Object.keys(expected)) {
      expect(translatableFields(type).map((f) => f.field)).toContain("name");
      expect(isTranslatable(type, "name")).toBe(true);
    }
  });

  it("maps each type to a coverage source with the right capability", () => {
    const covered = entityCoverageTypes();
    for (const [type, capability] of Object.entries(expected)) {
      expect(covered).toContain(type);
      expect(entitySource(type)?.capability).toBe(capability);
    }
  });

  it("#1118 — a campaign is translatable by its badge alone, under the capability that owns it", () => {
    expect(translatableFields("campaign").map((f) => f.field)).toEqual(["badgeLabel"]);
    expect(isTranslatable("campaign", "name")).toBe(false);
    expect(entityCoverageTypes()).toContain("campaign");
    expect(entitySource("campaign")?.capability).toBe("coupons:manage");
  });

  it("#1101 — the five unread types are gone from the registry AND the coverage sources", () => {
    const covered = entityCoverageTypes();
    for (const type of departed) {
      expect(translatableFields(type), type).toEqual([]);
      expect(entitySource(type), type).toBeUndefined();
      // A coverage source left behind would 404 the i18n dashboard widget,
      // which walks every source it is given.
      expect(covered, type).not.toContain(type);
    }
  });

  it("still rejects an unregistered entity type (default-deny)", () => {
    expect(entitySource("not_a_type")).toBeUndefined();
    expect(isTranslatable("not_a_type", "name")).toBe(false);
  });
});
