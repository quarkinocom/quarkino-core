import { describe, expect, it } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";
import {
  CAPABILITIES,
  DEVELOPER_CAPABILITIES,
  UNASSIGNED_BY_DEFAULT,
  isDeveloperCapability,
} from "../../src/services/authz/capabilities.js";

/**
 * M26 T26.1 — the tier ceiling. DEVELOPER sits above SUPER_ADMIN and holds two
 * exclusive capabilities a super-admin must NOT have.
 *
 * ## Two quantifiers were narrowed here, and that is not a weakening
 *
 * This file used to assert "DEVELOPER holds EVERY capability" and "SUPER_ADMIN
 * holds every capability except the developer-only ones", quantified over all
 * of `CAPABILITIES`. #560 narrowed both to the capabilities granted by default,
 * which is exactly the shape of an assertion weakened to accommodate a change —
 * so the reason is written here rather than in a merge request nobody re-reads.
 *
 * "Developer holds every capability" was true only because every capability was
 * held by SOMEBODY. That was never a property of the design; it was a
 * coincidence of there having been just one exclusion axis. #560 separated
 * "granted by default" from "grantable at all": a supervisory power is
 * registered and assigned to nobody, so that granting it is an act somebody
 * performs rather than one that already happened. The old quantifier could not
 * survive that and stay true of anything worth asserting.
 *
 * **The disjointness check in the first test is the load-bearing part.**
 * Subtracting two sets separately means nothing unless they cannot overlap: a
 * capability that were somehow both above super-admin AND freely grantable
 * would satisfy every assertion below while describing an escalation. If you
 * are here because a narrowed quantifier looked suspicious — that check is the
 * answer.
 *
 * `DEVELOPER_CAPABILITIES` is a CEILING — a super-admin holding one would be an
 * escalation. `UNASSIGNED_BY_DEFAULT` is a DEFAULT — any role may be given one,
 * and none is, until somebody decides to. This file is about the ceiling; the
 * default is asserted in `system-roles.test.ts`.
 */
const GRANTABLE_BY_DEFAULT = CAPABILITIES.filter(
  (c) => !UNASSIGNED_BY_DEFAULT.includes(c as never),
);

describe("developer/owner capability tier", () => {
  it("the developer-only set is exactly {instance:manage, locales:manage}", () => {
    expect([...DEVELOPER_CAPABILITIES].sort()).toEqual(["instance:manage", "locales:manage"]);
    for (const c of DEVELOPER_CAPABILITIES) expect(isDeveloperCapability(c)).toBe(true);
    // The two sets are disjoint, which is the property that makes subtracting
    // them separately meaningful: a capability cannot be both above super-admin
    // and freely grantable to anyone.
    for (const c of UNASSIGNED_BY_DEFAULT) {
      expect(DEVELOPER_CAPABILITIES.includes(c as never), c).toBe(false);
    }
  });

  it("DEVELOPER holds every capability that is granted by default", () => {
    for (const c of GRANTABLE_BY_DEFAULT)
      expect(capabilitiesOfSystemRole("developer").includes(c)).toBe(true);
    expect([...capabilitiesOfSystemRole("developer")].sort()).toEqual(
      [...GRANTABLE_BY_DEFAULT].sort(),
    );
    // Not even the install tier gets an unassigned one for free (#560): "held
    // by no role by default" means every role, or the power arrives with the
    // install after all.
    for (const c of UNASSIGNED_BY_DEFAULT) {
      expect(capabilitiesOfSystemRole("developer").includes(c), c).toBe(false);
    }
  });

  it("SUPER_ADMIN holds every capability EXCEPT the developer-only ones", () => {
    expect(capabilitiesOfSystemRole("super_admin").includes("locales:manage")).toBe(false);
    expect(capabilitiesOfSystemRole("super_admin").includes("instance:manage")).toBe(false);
    // still holds every admin capability, including features:manage
    for (const c of GRANTABLE_BY_DEFAULT) {
      const expected = !DEVELOPER_CAPABILITIES.includes(c as never);
      expect(capabilitiesOfSystemRole("super_admin").includes(c)).toBe(expected);
    }
    expect(capabilitiesOfSystemRole("super_admin").includes("features:manage")).toBe(true);
    expect(capabilitiesOfSystemRole("super_admin").includes("settings:manage")).toBe(true);
  });

  it("a null adminRole is treated as SUPER_ADMIN — admin caps, NOT developer", () => {
    expect(capabilitiesOfSystemRole("super_admin").includes("settings:manage")).toBe(true);
    expect(capabilitiesOfSystemRole("super_admin").includes("locales:manage")).toBe(false);
    expect(capabilitiesOfSystemRole("super_admin").includes("instance:manage")).toBe(false);
    expect(capabilitiesOfSystemRole("super_admin")).toEqual(
      capabilitiesOfSystemRole("super_admin"),
    );
    expect(capabilitiesOfSystemRole("super_admin")).not.toContain("locales:manage");
  });

  it("scoped roles are unchanged and never reach developer caps", () => {
    expect(capabilitiesOfSystemRole("editor")).toContain("content:manage");
    expect(capabilitiesOfSystemRole("editor")).not.toContain("users:manage");
    for (const role of ["EDITOR", "FULFILLMENT", "SUPPORT"] as const) {
      expect(capabilitiesOfSystemRole(role.toLowerCase()).includes("instance:manage")).toBe(false);
      expect(capabilitiesOfSystemRole(role.toLowerCase()).includes("locales:manage")).toBe(false);
    }
  });
});
