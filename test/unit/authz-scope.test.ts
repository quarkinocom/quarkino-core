import { describe, expect, it } from "vitest";
import {
  mayActOnRecord,
  orgScopeFor,
  parseGrant,
  scopeFor,
  scopedWhere,
  whereForScope,
} from "../../src/services/authz/scope.js";
import { permissionGranted } from "../../src/services/authz/catalog.js";
import { scopedPermissionsFor } from "../../src/services/authz/permission-resolver.js";

/**
 * Record-level scope (M33 T33.3a).
 *
 * The three properties that decide whether this is a security control or a
 * decoration: the scope reaches the QUERY, the widest grant wins, and an
 * unowned row belongs to nobody.
 */

describe("parsing a scoped grant", () => {
  it("splits the suffix, and treats an unsuffixed grant as unscoped", () => {
    // `orgScope` is the second axis T33.5b added: a grant that says nothing
    // about organisations reaches only the acting one, which is why the default
    // is `own_org` rather than `all_orgs`.
    expect(parseGrant("content.blog.edit:own")).toEqual({
      permission: "content.blog.edit",
      scope: "own",
      orgScope: "own_org",
    });
    expect(parseGrant("content.blog.edit")).toEqual({
      permission: "content.blog.edit",
      scope: "all",
      orgScope: "own_org",
    });
    // The cross-organisation suffix widens the organisation axis and says
    // nothing about record ownership — a suffix that widened one and quietly
    // narrowed the other would be a trap.
    expect(parseGrant("content.blog.edit:all_orgs")).toEqual({
      permission: "content.blog.edit",
      scope: "all",
      orgScope: "all_orgs",
    });
  });

  it("ignores a suffix that is not a scope, rather than inventing one", () => {
    // `orders.view:everything` is not a narrower grant; it is a typo, and
    // reading it as a scope would silently widen or narrow somebody.
    expect(parseGrant("orders.view:everything").scope).toBe("all");
    expect(parseGrant("orders.view:everything").permission).toBe("orders.view:everything");
  });
});

describe("how far a capability asked by name reaches (#222)", () => {
  // `content:manage` is not a permission, so it matched no grant, and somebody
  // who held it for every organisation was refused what is the instance's.
  it("reaches every organisation where all it stands for does, and no other way", () => {
    const reach = (granted: string) =>
      orgScopeFor(scopedPermissionsFor([granted]), "content:manage");
    expect(reach("content:manage@all_orgs")).toBe("all_orgs");
    expect(reach("content:manage")).toBe("own_org");
    expect(orgScopeFor(["content_types.edit:all_orgs"], "content:manage")).toBe("own_org");
  });
});

describe("the widest scope wins", () => {
  it("gives `all` when the actor holds both", () => {
    // Additive unions must never take away: adding a narrow role to somebody
    // who already holds a broad one cannot reduce what they may do.
    expect(scopeFor(["content.blog.edit:own", "content.blog.edit"], "content.blog.edit")).toBe(
      "all",
    );
    expect(scopeFor(["content.blog.edit", "content.blog.edit:own"], "content.blog.edit")).toBe(
      "all",
    );
  });

  it("gives `own` when that is all they hold, and null when they hold neither", () => {
    expect(scopeFor(["content.blog.edit:own"], "content.blog.edit")).toBe("own");
    expect(scopeFor(["content.blog.view"], "content.blog.edit")).toBeNull();
    expect(scopeFor([], "content.blog.edit")).toBeNull();
  });

  it("still respects the wildcard rules it inherits", () => {
    expect(scopeFor(["content.*.edit:own"], "content.blog_post.edit")).toBe("own");
    // The sibling-key collision stays refused.
    expect(scopeFor(["content.blog.edit:own"], "content.blog_post.edit")).toBeNull();
    // …and a wildcard still never reaches the install tier.
    expect(scopeFor(["*.config"], "instance.config")).toBeNull();
    expect(scopeFor(["instance.config"], "instance.config")).toBe("all");
  });
});

describe("the scope reaches the query, not a filter after it", () => {
  it("produces a where fragment for `own`", () => {
    expect(whereForScope("own", "ownedById", "u1")).toEqual({ ownedById: "u1" });
  });

  it("contributes NOTHING for `all`, so an unscoped query is unchanged", () => {
    // The property that lets this ship without touching anybody's behaviour.
    expect(whereForScope("all", "ownedById", "u1")).toEqual({});
  });

  it("hands a caller the verdict and the fragment together", () => {
    expect(scopedWhere(["content.blog.list:own"], "content.blog.list", "ownedById", "u1")).toEqual({
      allowed: true,
      where: { ownedById: "u1" },
      scope: "own",
    });
    expect(scopedWhere([], "content.blog.list", "ownedById", "u1")).toEqual({
      allowed: false,
      where: {},
      scope: null,
    });
  });
});

describe("the null-owner rule", () => {
  it("an unowned row belongs to NOBODY — an :own grant never reaches it", () => {
    // The alternative reading — unowned means everyone's — would hand every
    // `:own` holder the entire pre-migration archive.
    expect(mayActOnRecord("own", null, "u1")).toBe(false);
    expect(mayActOnRecord("own", "u1", "u1")).toBe(true);
    expect(mayActOnRecord("own", "u2", "u1")).toBe(false);
  });

  it("an unscoped grant still reaches it", () => {
    expect(mayActOnRecord("all", null, "u1")).toBe(true);
  });

  it("no grant reaches nothing", () => {
    expect(mayActOnRecord(null, "u1", "u1")).toBe(false);
  });

  it("the fragment cannot match a null owner either — the two agree", () => {
    // A row-level rule that disagreed with the query-level one would be a leak
    // through whichever door the test did not look at.
    const { ownedById } = whereForScope("own", "ownedById", "u1") as { ownedById: string };
    expect(ownedById).toBe("u1");
    expect(ownedById).not.toBeNull();
  });
});

/**
 * The invariant #551 broke: the ROUTE GATE and the SCOPE RESOLVER must agree
 * about whether a grant covers a permission.
 *
 * They disagreed for every suffixed grant. `permissionGranted` passed the raw
 * string to `grantCovers`, which splits on "." — so `orders.report:all_orgs`
 * ended in a segment `report:all_orgs` that never equalled `report`, and the
 * gate refused a role that `scopeFor` resolved to "all". Latent only because no
 * shipped role carried a suffixed grant yet.
 *
 * This is a table rather than one case because the bug was in the SHAPE of the
 * input, not in any one suffix: three of these four rows failed before the fix.
 */
describe("the gate and the resolver agree on every grant form (#551)", () => {
  const FORMS = ["", ":own", ":all", ":all_orgs"] as const;

  it.each(FORMS)('a grant carrying "%s" is seen by both halves', (suffix) => {
    const grants = [`orders.report${suffix}`];
    expect(permissionGranted(grants, "orders.report")).toBe(true);
    expect(scopeFor(grants, "orders.report")).not.toBeNull();
  });

  it("still refuses a permission nothing grants, in every form", () => {
    for (const suffix of FORMS) {
      const grants = [`orders.report${suffix}`];
      expect(permissionGranted(grants, "orders.refund")).toBe(false);
      expect(scopeFor(grants, "orders.refund")).toBeNull();
    }
  });

  it("keeps the developer-tier wildcard refusal on the PARSED permission", () => {
    // Reading the raw grant here would let a suffixed wildcard through a gate
    // that the unsuffixed one fails — the regression the fix must not introduce.
    for (const suffix of FORMS) {
      const wildcard = [`developer.*${suffix}`];
      expect(permissionGranted(wildcard, "developer.impersonate")).toBe(
        permissionGranted([`developer.*`], "developer.impersonate"),
      );
    }
  });
});
