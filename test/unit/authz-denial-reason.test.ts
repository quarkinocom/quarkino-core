import { describe, expect, it } from "vitest";
import { denialReason, DENIAL_REASONS } from "../../src/services/authz/denial-explainer.js";
import { permissionsForCapabilities } from "../../src/services/authz/permission-resolver.js";

/**
 * Which refusal gets named (#151, M34).
 *
 * The endpoint bundle proves the VERDICT by driving real routes. This proves
 * the REASON, which is the half that has no route to drive: one of the answers
 * describes a grant shape the database cannot hold until roles grant
 * permissions directly (T33.2c), and shipping that branch unproven would mean
 * discovering on the day it goes live that it says `no_grant_covers` instead.
 */

const held = (...capabilities: string[]) => permissionsForCapabilities(capabilities as never[]);

const base = { roleCount: 1, isRoot: true, globallyHeld: [] as string[] };

describe("denialReason (#151)", () => {
  it("is the ordinary answer when roles exist and none of them covers it", () => {
    expect(
      denialReason({ ...base, permission: "orders.process", held: held("media:manage") }),
    ).toBe("no_grant_covers");
  });

  it("names an empty role set before anything else about grants", () => {
    expect(denialReason({ ...base, roleCount: 0, permission: "orders.process", held: [] })).toBe(
      "no_roles_in_context",
    );
  });

  it("distinguishes a narrowing from an absence, inside an organisation", () => {
    const permission = "orders.process";
    const globallyHeld = held("orders:manage");

    // Held at the instance, absent in the organisation's role: a narrowing.
    expect(
      denialReason({
        permission,
        held: held("content:manage"),
        globallyHeld,
        roleCount: 1,
        isRoot: false,
      }),
    ).toBe("capability_not_in_organization_role");

    // Not held anywhere: an absence, and the same sentence would be a lie.
    expect(
      denialReason({
        permission,
        held: held("content:manage"),
        globallyHeld: [],
        roleCount: 1,
        isRoot: false,
      }),
    ).toBe("no_grant_covers");

    // At the instance there is no narrowing to report, whatever else is true.
    expect(
      denialReason({
        permission,
        held: held("content:manage"),
        globallyHeld,
        roleCount: 1,
        isRoot: true,
      }),
    ).toBe("no_grant_covers");
  });

  /**
   * The forward-looking branch. `permissionGranted` refuses a wildcard over an
   * install-tier resource TODAY; nothing can write such a grant until T33.2c.
   * Fed the grant directly, the derivation has to say so rather than fall
   * through to "none of the roles grants this" — which would send an operator
   * to add a grant that is already there.
   */
  it("says a wildcard cannot reach the install tier, when a wildcard is what they hold", () => {
    expect(denialReason({ ...base, permission: "instance.config", held: ["*.config"] })).toBe(
      "developer_tier_not_reachable_by_wildcard",
    );
    expect(denialReason({ ...base, permission: "locales.config", held: ["*.*"] })).toBe(
      "developer_tier_not_reachable_by_wildcard",
    );
    // An EXPLICIT grant is not refused at all, so it never reaches this
    // function — the contrast that makes the rule a rule.
    expect(
      denialReason({ ...base, permission: "instance.config", held: ["settings.config"] }),
    ).toBe("no_grant_covers");
  });

  it("never invents a reason outside the declared set", () => {
    const answers = new Set(
      [
        denialReason({ ...base, permission: "orders.process", held: [] }),
        denialReason({ ...base, roleCount: 0, permission: "orders.process", held: [] }),
        denialReason({ ...base, permission: "instance.config", held: ["*.config"] }),
      ].map(String),
    );
    for (const answer of answers) expect(DENIAL_REASONS).toContain(answer);
  });
});
