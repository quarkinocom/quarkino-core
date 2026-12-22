import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import { defineBulkAction } from "../../src/services/admin-bulk/define.js";
import {
  buildBulkRegistryForTests,
  bulkActionsForAdmin,
} from "../../src/services/admin-bulk/registry.js";
import type { BulkActionDefinition } from "../../src/services/admin-bulk/types.js";
import { composeFirstParty } from "../helpers/composition.js";

// T21.5 — the bulk-action registry guards + capability filter. The actions are
// the modules' (M76 D76.4), so the file composes them.
await composeFirstParty();

const ok: BulkActionDefinition = {
  resource: "entries",
  action: "sample",
  label: "Sample",
  capability: "content:manage",
  check: async () => {},
  run: async () => {},
};

describe("admin bulk registry (T21.5)", () => {
  it("rejects unknown resource / bad action / unknown capability / empty label", () => {
    expect(() => defineBulkAction({ ...ok, resource: "nope" })).toThrow(/unknown resource/);
    expect(() => defineBulkAction({ ...ok, action: "Bad Action" })).toThrow(/snake_case/);
    expect(() => defineBulkAction({ ...ok, label: " " })).toThrow(/needs a label/);
    // F-296: an action without a check would rehearse as all-succeed.
    expect(() =>
      defineBulkAction({ ...ok, check: undefined as unknown as BulkActionDefinition["check"] }),
    ).toThrow(/needs a check/);
    expect(() =>
      // @ts-expect-error — intentionally invalid capability
      defineBulkAction({ ...ok, capability: "nope:manage" }),
    ).toThrow(/unknown capability/);
  });

  it("throws on a duplicate (resource, action)", () => {
    expect(() => buildBulkRegistryForTests([ok, { ...ok }])).toThrow(/Duplicate/);
  });

  it("filters actions by capability", () => {
    // EDITOR has content:manage → entries actions; no users:manage → none for users.
    const entryActions = bulkActionsForAdmin("entries", capabilitiesOfSystemRole("editor")).map(
      (a) => a.action,
    );
    expect(entryActions).toEqual(expect.arrayContaining(["publish", "unpublish", "delete"]));
    expect(bulkActionsForAdmin("users", capabilitiesOfSystemRole("editor"))).toEqual([]);
    // SUPER gets the user actions.
    expect(
      bulkActionsForAdmin("users", capabilitiesOfSystemRole("super_admin")).map((a) => a.action),
    ).toEqual(expect.arrayContaining(["deactivate", "reactivate", "delete"]));
  });
});
