import {} from "../helpers/actors.js";
import { describe, expect, it } from "vitest";
import { capabilityGrantsFor } from "../../src/services/authz/capability-registry.js";
import { systemRoles } from "../../src/services/authz/reference-data.js";
import { firstPartyComposition } from "../../src/modules/first-party-units.js";
import { runInComposition } from "../../src/modules/composed.js";
import { SYSTEM_ROLES, type SystemRoleSpec } from "../../src/services/authz/system-roles.js";
import {
  CAPABILITIES,
  DEVELOPER_CAPABILITIES,
  UNASSIGNED_BY_DEFAULT,
} from "../../src/services/authz/capabilities.js";

/** The developer-only tier as a set, for the difference asserted below. */
const DEVELOPER_ONLY = new Set<string>(DEVELOPER_CAPABILITIES);

/**
 * The system roles, and the one thing that could silently drift (M33 T33.1a).
 *
 * The grants used to be a LITERAL snapshot in a migration
 * (`20260822140000_roles_as_data`, then one migration per capability added),
 * read back here and compared with the specs, because an instance deployed by
 * `migrate deploy` might never run the seed. Since M71 an install and every
 * upgrade write them through reference sync, from `systemRoles`' rows, and
 * the squash removed the migrations that inserted them (M73 T73.6). So what is
 * compared now is those rows: what an install writes, read from the unit that
 * writes it, and never an empty set.
 */

/** Each role's grants, as the `authz.system-roles` unit writes them. */
async function grantsSynced(): Promise<Map<string, Set<string>>> {
  // No language set: the seeded names are the English ones (#221), and the grants do not
  // depend on the language at all.
  const tx = { setting: { findUnique: async () => null } };
  const rows = await runInComposition(firstPartyComposition(), () =>
    systemRoles.rows({ defaultLocale: "en" } as never, tx as never),
  );
  return new Map(rows.map((row) => [row.key, new Set(row.fields.grants as string[])]));
}

describe("the system roles (M33 T33.1a)", () => {
  it("has seven roles with distinct keys and ids", () => {
    expect(SYSTEM_ROLES.map((r) => r.key).sort()).toEqual([
      "developer",
      "editor",
      "fulfillment",
      "super_admin",
      "support",
      // The helpdesk's two (#182).
      "support_agent",
      "support_lead",
    ]);
    expect(new Set(SYSTEM_ROLES.map((r) => r.key)).size).toBe(SYSTEM_ROLES.length);
    expect(new Set(SYSTEM_ROLES.map((r) => r.id)).size).toBe(SYSTEM_ROLES.length);
  });

  it("ranks developer strictly above super-admin, and both above the rest", () => {
    const level = (key: string): number => SYSTEM_ROLES.find((r) => r.key === key)!.level;
    expect(level("developer")).toBeGreaterThan(level("super_admin"));
    for (const key of ["editor", "fulfillment", "support"]) {
      expect(level("super_admin")).toBeGreaterThan(level(key));
    }
    // The three operational roles are peers: none may act on another.
    expect(new Set(["editor", "fulfillment", "support"].map(level)).size).toBe(1);
  });

  it("pins the grant sets the legacy enum used to produce — nobody's access moved", () => {
    // #537 turned `capabilitiesOfSystemRole(adminRole.toLowerCase())` into stated lists. These are the
    // sets that function returned, written out, so the move cannot have quietly
    // widened or narrowed anyone.
    //
    // The three operational roles are still exactly what the enum produced. The
    // two top roles have grown by the capabilities later milestones added, and
    // the counts stay LITERAL rather than derived from `CAPABILITIES.length`:
    // a number computed from the vocabulary would agree with itself no matter
    // what was added, which is the one thing this assertion exists to stop.
    const byKey = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, [...r.capabilities].sort()]));
    expect(byKey["editor"]).toEqual([
      "content:manage",
      "forms:manage",
      "media:manage",
      "menus:manage",
      "specs:manage",
      "taxonomy:manage",
    ]);
    // M39 added the order desk to fulfilment — building an order for a customer
    // on the phone is this role's job. The two MONEY powers (`order_discounts`,
    // `order_payments`) deliberately did not: see the seeded-role separation
    // asserted below.
    //
    // M81 T81.8 added `payments:review`: the payments queue was split by what
    // a payment is for, and this role held all of it through `orders.create`.
    // Its access did not move; the name for the half that is not an order's did.
    expect(byKey["fulfillment"]).toEqual([
      "coupons:manage",
      "order_desk:manage",
      "orders:manage",
      "payments:review",
      "shipping:manage",
    ]);
    expect(byKey["support"]).toEqual([
      "cases:manage",
      "newsletter:manage",
      "submissions:manage",
      "ugc:manage",
    ]);
    expect(byKey["support_agent"]).toEqual(["helpdesk:work"]);
    expect(byKey["support_lead"]).toEqual([
      "helpdesk:assign",
      "helpdesk:moderate",
      "helpdesk:oversee",
      "helpdesk:reports",
      "helpdesk:work",
    ]);
    // The two top roles were pinned by COUNT until M50 T50.5a — 20/18 at #537,
    // then 28/26 after five milestones had each added one. Both numbers are now
    // derived, and the reason is worth keeping because the previous comment
    // argued the other way and was right about its own risk.
    //
    // It said a number computed from the vocabulary "would agree with itself no
    // matter what was added". True — and that is what these two roles ARE:
    // `developer` is declared as `CAPABILITIES` and `super_admin` as that minus
    // the developer tier, so any count derived from those sources is a
    // tautology. The literal was therefore never asserting who holds what. It
    // was asserting that SOMEBODY ADDED A CAPABILITY AT ALL — a change
    // detector, valuable, and the wrong instrument in a parallel round: two
    // lanes each adding one both write a correct local number and the merge is
    // silently wrong, which is §3b of the round contract exactly.
    //
    // What replaced it then was the assertion below demanding a MIGRATION
    // behind every declared grant. Since the squash (M73 T73.6) there is no
    // second place a grant can be missing from: sync writes the grants from
    // these specs, and the assertion below reads what it writes.
    //
    // So what is asserted here is the relationship, which is a real claim:
    // `developer` holds everything (it stops being a tautology the moment an
    // unassigned capability exists, and then it FAILS until somebody states the
    // exclusion), and `super_admin` is exactly that minus the developer tier —
    // no more, and no less.
    //
    // M49 T49.4 wrote the first unassigned capability, `supervision:read`, and
    // this assertion failed exactly as its author predicted it would: 28 where
    // 29 was expected, naming the missing entry. The exclusion is now stated,
    // which is what the prediction asked for — and it is worth recording that
    // the failure arrived at the merge boundary, from a lane that had already
    // asserted the same fact three times in its own tests below. None of those
    // could catch this, because each asks "does any role hold it?" and this one
    // asks "is `developer` still everything?". They are different claims, and
    // the second is the one that goes quietly wrong.
    const unassigned = new Set<string>(UNASSIGNED_BY_DEFAULT);
    expect(byKey["developer"]).toEqual([...CAPABILITIES].filter((c) => !unassigned.has(c)).sort());
    expect(byKey["super_admin"]).toEqual(
      [...CAPABILITIES].filter((c) => !DEVELOPER_ONLY.has(c) && !unassigned.has(c)).sort(),
    );
    // And the tier itself is pinned LITERALLY, because it is a genuine claim
    // about the world rather than about the code: these two are the root
    // settings a super-admin may not reach, and a third arriving is a decision
    // somebody must make deliberately. Two entries, unchanged by any milestone
    // that adds an ordinary capability — so it cannot become nobody's number.
    expect([...DEVELOPER_CAPABILITIES].sort()).toEqual(["instance:manage", "locales:manage"]);
    // The capability exists to be WITHHELD, so the assertion that matters is
    // that an operational role does not get it by administering people.
    expect(byKey["support"]).not.toContain("personal_data:export");
    expect(byKey["super_admin"]).toContain("organizations:manage");
    expect(byKey["super_admin"]).toContain("impersonation:manage");
    // NOT support, deliberately: they are who impersonation is for, and the
    // action denylist that makes such a session safe (T34.1c) does not exist
    // yet. A super-admin can mint a role carrying it the moment one is wanted.
    expect(byKey["support"]).not.toContain("impersonation:manage");
    expect(byKey["super_admin"]).toContain("memberships:manage");
    expect(byKey["super_admin"]).not.toContain("instance:manage");
    // #278 AC 4: reopening is supervisory. The assertion that matters is the
    // negative one — `fulfillment` closes orders and must not be able to
    // reverse a closure by holding `orders:manage`.
    expect(byKey["super_admin"]).toContain("order_reopen:manage");
    expect(byKey["fulfillment"]).not.toContain("order_reopen:manage");
  });

  /**
   * #560 — a capability registered and assigned to NOBODY.
   *
   * "See what another operator did" is a power over colleagues, and the owner's
   * decision was that it arrives by a deliberate grant rather than with the
   * install. `SUPER_ADMIN_CAPABILITIES` is derived as "everything except the
   * developer tier", so without a third exclusion set a new capability reaches
   * super-admin the moment it is written — which is the opposite of the
   * decision.
   *
   * Asserted over EVERY role including developer: "not held by any role by
   * default" means every role, or the power arrives with the install after all.
   */
  it("no seeded role holds a capability registered as unassigned (#560)", () => {
    expect(UNASSIGNED_BY_DEFAULT.length).toBeGreaterThan(0);
    for (const role of SYSTEM_ROLES) {
      for (const capability of UNASSIGNED_BY_DEFAULT) {
        expect(
          [role.key, role.capabilities.includes(capability)],
          `${role.key} holds "${capability}", which is registered as unassigned`,
        ).toEqual([role.key, false]);
      }
    }
    // The vocabulary still carries it — registered, not omitted. A capability
    // nobody may hold and nobody may grant is not a control, it is a typo.
    for (const capability of UNASSIGNED_BY_DEFAULT) {
      expect(CAPABILITIES).toContain(capability);
    }
  });

  /**
   * M39 D39.5 — separation of duties, held to its word.
   *
   * The person who composes an order at a price nobody published must not also
   * be the person whose word marks it paid: that pair is the textbook
   * internal-fraud path in retail, and a control that is one seed edit away
   * from being lost is not a control.
   *
   * The two all-powerful tiers are exempt by definition — a super-admin holds
   * everything, and pretending otherwise would be theatre. The assertion is
   * about the OPERATIONAL roles, which are the ones a shop actually hands out.
   */
  /**
   * M39 D39.5, the other half: the DESK role must not be able to mark an order
   * paid at all, not merely "not both". `order_desk:manage` is what fulfilment
   * holds, and a shop that hands it out is not thereby handing out the power to
   * declare money received.
   */
  it("the seeded desk role cannot declare an order paid", () => {
    const fulfillment = SYSTEM_ROLES.find((role) => role.key === "fulfillment")!;
    expect(fulfillment.capabilities).toContain("order_desk:manage");
    expect(fulfillment.capabilities).not.toContain("order_payments:manage");
  });

  it("no seeded operational role holds both discretionary pricing and marking-paid", () => {
    const operational = SYSTEM_ROLES.filter(
      (role) => role.key !== "developer" && role.key !== "super_admin",
    );
    for (const role of operational) {
      const held = new Set(role.capabilities);
      expect([
        role.key,
        held.has("order_discounts:manage") && held.has("order_payments:manage"),
      ]).toEqual([role.key, false]);
    }
  });
});

describe("what an install grants cannot drift from the code", () => {
  it.each(SYSTEM_ROLES as SystemRoleSpec[])(
    "$key is granted exactly its spec and what the composed capabilities grant it",
    async (spec) => {
      const synced = [...((await grantsSynced()).get(spec.key) ?? new Set())].sort();
      expect(synced.length, `the sync grants "${spec.key}" nothing`).toBeGreaterThan(0);
      expect(synced).toEqual(
        [...new Set([...spec.capabilities, ...capabilityGrantsFor(spec.key)])].sort(),
      );
    },
  );

  it("grants no unassigned capability, to any role", async () => {
    for (const grants of (await grantsSynced()).values()) {
      for (const capability of UNASSIGNED_BY_DEFAULT) {
        expect([...grants]).not.toContain(capability);
      }
    }
  });

  it("writes all five roles and nothing else", async () => {
    expect([...(await grantsSynced()).keys()].sort()).toEqual(
      SYSTEM_ROLES.map((r) => r.key).sort(),
    );
  });

  it("gives the developer every capability and the super-admin all but the developer tier", async () => {
    const synced = await grantsSynced();
    const developer = synced.get("developer")!;
    const superAdmin = synced.get("super_admin")!;
    expect(developer.size).toBe(superAdmin.size + 2);
    expect(superAdmin.has("instance:manage")).toBe(false);
    expect(superAdmin.has("locales:manage")).toBe(false);
    expect(developer.has("instance:manage")).toBe(true);
    // `audit:read` is the one capability whose suffix is not `manage`; it is in
    // the vocabulary and must be granted, not skipped by a `:manage` filter.
    expect(superAdmin.has("audit:read")).toBe(true);
  });
});
