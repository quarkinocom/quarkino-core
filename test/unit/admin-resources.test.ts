import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import {
  ADMIN_RESOURCES,
  assertResourceAllowed,
  capabilityForResource,
  isAdminResource,
} from "../../src/services/admin/admin-resources.js";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";

// T21.4 — the resource → capability map shared by saved views + bulk actions.

/** The i18n messageKey of the AppError a thunk throws (M27). */
function throwKey(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { messageKey?: string }).messageKey;
  }
  throw new Error("expected the call to throw");
}

describe("admin-resources (T21.4)", () => {
  it("every mapped capability is a real capability", () => {
    for (const cap of Object.values(ADMIN_RESOURCES)) {
      expect(CAPABILITIES).toContain(cap);
    }
  });

  it("recognizes known resources and rejects unknown ones", () => {
    expect(isAdminResource("users")).toBe(true);
    expect(isAdminResource("nope")).toBe(false);
    expect(capabilityForResource("orders")).toBe("orders:manage");
    expect(capabilityForResource("nope")).toBeUndefined();
  });

  it("assertResourceAllowed: 400 unknown, 403 without capability, ok for SUPER", () => {
    expect(throwKey(() => assertResourceAllowed("nope", new Set()))).toBe("admin.unknown_resource");
    // EDITOR lacks users:manage
    expect(
      throwKey(() => assertResourceAllowed("users", new Set(capabilitiesOfSystemRole("editor")))),
    ).toBe("admin.missing_capability_resource");
    // EDITOR has content:manage → entries allowed
    expect(() =>
      assertResourceAllowed("entries", new Set(capabilitiesOfSystemRole("editor"))),
    ).not.toThrow();
    // A legacy null adminRole still means full admin access, so it must resolve
    // to the SUPER_ADMIN set — NOT to an empty one.
    expect(() =>
      assertResourceAllowed("users", new Set(capabilitiesOfSystemRole("super_admin"))),
    ).not.toThrow();
  });
});
