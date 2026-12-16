import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import { resolvePermissions } from "../../src/services/authz/permission-resolver.js";
import { invalidateUser } from "../../src/services/authz/capability-resolver.js";
import { permissionGranted, isDeclaredPermission } from "../../src/services/authz/catalog.js";
import { scopeFor, orgScopeFor } from "../../src/services/authz/scope.js";
import { UNASSIGNED_BY_DEFAULT } from "../../src/services/authz/capabilities.js";

/**
 * The supervisory capability, held by somebody (#560).
 *
 * The assertion this file exists to make is not "the string is in the catalog".
 * Roles grant the twenty-odd COARSE capabilities and routes check FINE
 * permissions, so a permission no capability expands to is a gate nobody can
 * pass — and it is indistinguishable from a gate that works, right up until
 * somebody needs to pass it. The only test that can tell those apart builds an
 * operator, gives them a role carrying the capability, resolves what they hold
 * against the real database, and checks the gate's own predicate.
 *
 * `supervision:read` is registered UNASSIGNED, which makes that stronger rather
 * than weaker: no seeded role carries it, so if the chain from capability to
 * permission were broken there would be nobody in the system to notice.
 */

const SUPERVISION = "supervision.list";

beforeEach(async () => {
  await resetDatabase();
});

/** A user holding exactly these grants, through a role minted for them. */
async function operatorHolding(...grants: string[]): Promise<string> {
  const user = await prisma.user.create({
    data: {
      email: `sup-${Math.random().toString(36).slice(2)}@example.com`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: {
        create: {
          role: {
            create: {
              key: `sup_${Math.random().toString(36).slice(2)}`,
              name: "Supervisor",
              level: 40,
              capabilities: { create: grants.map((capability) => ({ capability })) },
            },
          },
        },
      },
    },
  });
  await invalidateUser(user.id);
  return user.id;
}

describe("an operator can actually hold the supervisory capability (#560)", () => {
  it("resolves from a role row all the way to the permission a route checks", async () => {
    const userId = await operatorHolding("supervision:read");
    const held = await resolvePermissions(userId);

    expect(held).toContain(SUPERVISION);
    expect(permissionGranted(held, SUPERVISION)).toBe(true);
  });

  it("the permission is in the catalog, so a route declaring it boots", () => {
    // The boot guard (`assertDeclaredPermissions`) refuses a route that names a
    // permission the catalog lacks. This is the half that assertion covers —
    // necessary, and on its own worth nothing without the test above.
    expect(isDeclaredPermission(SUPERVISION)).toBe(true);
  });

  it("supervising is SEEING: the capability grants no write anywhere", async () => {
    const userId = await operatorHolding("supervision:read");
    const held = await resolvePermissions(userId);

    for (const verb of ["create", "edit", "trash", "destroy", "process", "config", "permit"]) {
      expect(permissionGranted(held, `supervision.${verb}`), verb).toBe(false);
    }
    // …and it reaches nothing but its own resource. A supervisory grant that
    // quietly carried `users.list` would be a bigger power than the one asked
    // for, and nobody would have said so out loud.
    expect(permissionGranted(held, "users.list")).toBe(false);
    expect(permissionGranted(held, "orders.list")).toBe(false);
    expect(permissionGranted(held, "audit.list")).toBe(false);
  });

  it("an operator without it does not hold it, however senior", async () => {
    const userId = await operatorHolding("users:manage", "orders:manage", "audit:read");
    const held = await resolvePermissions(userId);
    expect(permissionGranted(held, SUPERVISION)).toBe(false);
  });

  it("no seeded role hands it out — the vocabulary knows it is unassigned", () => {
    expect([...UNASSIGNED_BY_DEFAULT]).toContain("supervision:read");
  });

  /**
   * #551, pinned rather than trusted from a comment.
   *
   * `permissionGranted` used to compare a raw grant segment-wise, so a stored
   * `supervision.list:all_orgs` yielded a last segment of `list:all_orgs`,
   * which never equals `list` — the gate refused a role that `scopeFor`
   * resolved perfectly well. Two halves of one system disagreeing about one
   * input, latent until a scoped grant was actually persisted.
   *
   * #560 is the feature that persists one, so the regression is asserted here
   * where it would first be felt rather than left to the fix's own comment.
   */
  it("agrees with scopeFor about a scoped grant (#551)", () => {
    for (const suffixed of [
      `${SUPERVISION}:own`,
      `${SUPERVISION}:all`,
      `${SUPERVISION}:all_orgs`,
    ]) {
      expect(permissionGranted([suffixed], SUPERVISION), suffixed).toBe(true);
      expect(scopeFor([suffixed], SUPERVISION), suffixed).not.toBeNull();
    }
    expect(orgScopeFor([`${SUPERVISION}:all_orgs`], SUPERVISION)).toBe("all_orgs");
    expect(orgScopeFor([SUPERVISION], SUPERVISION)).toBe("own_org");
  });

  /**
   * The boundary of the grant vocabulary, asserted because #560 is the first
   * feature likely to tempt somebody past it.
   *
   * `parseGrant` splits on the LAST colon and understands exactly one suffix:
   * `:own`, `:all` or `:all_orgs`. The two axes cannot be combined in one
   * string, and a grant that tries grants NOTHING — deny-by-default, which is
   * the right answer and a silent one. Recorded here so the next person meets
   * it as a documented boundary rather than as a role that mysteriously does
   * nothing.
   *
   * A caller who needs both reaches for the organisation context, not a second
   * suffix: the acting organisation already narrows every read through
   * `whereForOrg`, so the supervisory grant is scoped to it without saying so.
   */
  it("refuses a double suffix rather than half-reading it", () => {
    expect(permissionGranted([`${SUPERVISION}:own:all_orgs`], SUPERVISION)).toBe(false);
    expect(scopeFor([`${SUPERVISION}:own:all_orgs`], SUPERVISION)).toBeNull();
  });
});
