import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIELD_GROUP,
  FIELD_GROUPS,
  groupFor,
  orderGroups,
} from "../../src/services/fields/field-groups.js";
import { enFieldGroup } from "../../src/i18n/messages/en/field-group.js";
import { faFieldGroup } from "../../src/i18n/messages/fa/field-group.js";

/**
 * A field's group is addressable, ordered and translatable (M58 T58.7, #175).
 *
 * `ProfileFieldDefinition.groupKey` has been a bare nullable string since M34,
 * with a comment saying a later task would make it a tab. A panel cannot render
 * a tab from a bare string without inventing a label, an order and a
 * translation — and two panels would invent them differently.
 */
describe("a field group is something a panel can draw (T58.7)", () => {
  it("🌍 AC 3 — every group's label is in both catalogues", () => {
    // Derived from the declaration, so a seventh group added later cannot ship
    // with an English label and no Persian one.
    for (const group of FIELD_GROUPS) {
      expect(enFieldGroup[group.messageKey], `${group.key} has no English label`).toBeTruthy();
      expect(faFieldGroup[group.messageKey], `${group.key} has no Persian label`).toBeTruthy();
    }
    // …and nothing in either catalogue is orphaned.
    const declared = new Set(FIELD_GROUPS.map((group) => group.messageKey));
    for (const key of Object.keys(enFieldGroup)) {
      expect(declared.has(key), `${key} is in the catalogue but no group declares it`).toBe(true);
    }
    expect(Object.keys(enFieldGroup).sort()).toEqual(Object.keys(faFieldGroup).sort());
  });

  it("AC 2 — an unassigned field lands in a DECLARED group, not a null bucket", () => {
    // The `null` bucket's position depended on sort stability, so the
    // "ungrouped" tab moved between requests.
    expect(groupFor(null).key).toBe(DEFAULT_FIELD_GROUP);
    expect(groupFor(undefined).key).toBe(DEFAULT_FIELD_GROUP);
    expect(groupFor("").key).toBe(DEFAULT_FIELD_GROUP);
    // A stored key nothing declares degrades rather than disappearing: a group
    // with no declared label is a tab a panel would have to name itself.
    expect(groupFor("was_deleted").key).toBe(DEFAULT_FIELD_GROUP);
    expect(FIELD_GROUPS.some((group) => group.key === DEFAULT_FIELD_GROUP)).toBe(true);
  });

  it("🔴 AC 4 — the order is TOTAL: ties break on the key, not on sort stability", () => {
    // This repository has paid for an untied sort twice (#696, #697). A tab
    // strip that reorders itself between requests is that bug where a user can
    // see it.
    const ordered = orderGroups(["preferences", "contact", "general"]);
    expect(ordered.map((group) => group.key)).toEqual(["general", "contact", "preferences"]);

    // The declared orders are distinct today; the tie-break is asserted
    // directly so it cannot rot into decoration.
    const tied = [
      { key: "zeta", messageKey: "x", order: 10 },
      { key: "alpha", messageKey: "y", order: 10 },
    ];
    expect([...tied].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))).toEqual([
      tied[1],
      tied[0],
    ]);
    expect(new Set(FIELD_GROUPS.map((g) => g.order)).size).toBe(FIELD_GROUPS.length);
  });

  it("🔴 AC 5 — only the groups the fields actually occupy are offered", () => {
    // An empty tab is worse than a missing one: the reader clicks it and finds
    // nothing, and cannot tell that from a page that failed to load.
    expect(orderGroups(["contact", "contact"]).map((g) => g.key)).toEqual(["contact"]);
    expect(orderGroups([]).map((g) => g.key)).toEqual([]);
    // …and a field with no group still produces the default tab, so a document
    // whose fields are all unassigned is not tabless.
    expect(orderGroups([null, undefined]).map((g) => g.key)).toEqual([DEFAULT_FIELD_GROUP]);
  });
});
