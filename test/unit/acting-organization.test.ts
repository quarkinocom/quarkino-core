import { describe, expect, it } from "vitest";
import {
  ACTING_ORGANIZATION_HEADER,
  pickActingOrganization,
  requestedOrganizationKey,
} from "../../src/services/organization/acting-organization.js";
import type { ResolvedMembership } from "../../src/services/organization/membership.service.js";

/**
 * The acting-organisation rules, without a database (M33 T33.4b).
 *
 * `pickActingOrganization` is a pure function over already-resolved
 * memberships, which is the whole reason it is separate from the plugin: the
 * zero-, one- and many-membership defaults are three sentences that belong in a
 * table of cases, not in an endpoint test that has to build three databases to
 * say them.
 *
 * The endpoint suite next door then asserts the same rules through a real
 * request, because a rule that is only unit-tested is a rule the plugin can
 * forget to call.
 */

function membership(key: string, overrides: Partial<ResolvedMembership> = {}): ResolvedMembership {
  return {
    organizationId: `org_${key}`,
    organizationKey: key,
    organizationName: key,
    organizationStatus: "ACTIVE",
    roleId: null,
    declared: "ACTIVE",
    expiresAt: null,
    expired: false,
    effective: "ACTIVE",
    isRoot: key === "root",
    ...overrides,
  };
}

const root = () => membership("root");
const suspended = (key: string) => membership(key, { effective: "SUSPENDED" });

describe("the acting organisation (M33 T33.4b)", () => {
  describe("reading the header", () => {
    it("is x-organization, lowercase, because Fastify lowercases header names", () => {
      expect(ACTING_ORGANIZATION_HEADER).toBe("x-organization");
      expect(requestedOrganizationKey({ "x-organization": "acme" })).toBe("acme");
    });

    it("absent, blank and whitespace-only all mean 'no request'", () => {
      expect(requestedOrganizationKey({})).toBeUndefined();
      expect(requestedOrganizationKey({ "x-organization": "" })).toBeUndefined();
      expect(requestedOrganizationKey({ "x-organization": "   " })).toBeUndefined();
    });

    it("takes the first value when a client sends the header twice", () => {
      // Fastify hands duplicated headers over as an array. Taking the first is
      // arbitrary but deterministic; what matters is that it never becomes the
      // string "a,b", which would match no organisation and read as a bug.
      expect(requestedOrganizationKey({ "x-organization": ["acme", "other"] })).toBe("acme");
    });

    it("trims, so a stray space in a client's config is not a lock-out", () => {
      expect(requestedOrganizationKey({ "x-organization": "  acme " })).toBe("acme");
    });
  });

  describe("no header — the documented default (AC3)", () => {
    it("many memberships resolve to root, which is what every request meant before", () => {
      const picked = pickActingOrganization(undefined, [
        root(),
        membership("alpha"),
        membership("beta"),
      ]);
      expect(picked.key).toBe("root");
      expect(picked.isRoot).toBe(true);
    });

    it("one membership, and it is root — the ordinary single-tenant install", () => {
      expect(pickActingOrganization(undefined, [root()]).key).toBe("root");
    });

    it("one membership that is NOT root resolves to it rather than refusing", () => {
      // Reachable when root membership has been suspended deliberately: the
      // person still has exactly one place to act, so there is nothing to
      // disambiguate and refusing would be a lock-out with no upside.
      expect(pickActingOrganization(undefined, [suspended("root"), membership("alpha")]).key).toBe(
        "alpha",
      );
    });

    it("several non-root memberships and no root is refused, not guessed", () => {
      // Picking one would silently decide which company's data the caller is
      // about to change. The fix is a header, and the error says so.
      expect(() =>
        pickActingOrganization(undefined, [suspended("root"), membership("a"), membership("b")]),
      ).toThrow();
    });

    it("zero active memberships is refused (AC3, zero case)", () => {
      expect(() => pickActingOrganization(undefined, [])).toThrow();
      expect(() => pickActingOrganization(undefined, [suspended("root")])).toThrow();
    });
  });

  describe("a header naming an organisation (AC1, AC2)", () => {
    it("resolves to it, with the role held THERE rather than the caller's global one", () => {
      const picked = pickActingOrganization("alpha", [
        root(),
        membership("alpha", { roleId: "role_editor" }),
      ]);
      expect(picked).toMatchObject({ key: "alpha", roleId: "role_editor", isRoot: false });
    });

    it("refuses an unknown organisation and a non-member one with the SAME error (AC2)", () => {
      const memberships = [root(), membership("alpha")];
      const unknown = catchError(() => pickActingOrganization("does-not-exist", memberships));
      const notAMember = catchError(() => pickActingOrganization("beta", memberships));

      // Identical status and identical message: an attacker who can tell these
      // apart can enumerate the tenant list from one account.
      expect(unknown.statusCode).toBe(403);
      expect(unknown.statusCode).toBe(notAMember.statusCode);
      expect(unknown.messageKey).toBe(notAMember.messageKey);
    });

    it("refuses a suspended membership with that same error too (AC4)", () => {
      const refusal = catchError(() =>
        pickActingOrganization("alpha", [root(), suspended("alpha")]),
      );
      expect(refusal.statusCode).toBe(403);
      expect(refusal.messageKey).toBe("authz.organization_unknown_or_not_a_member");
    });

    it("root can be named explicitly, so a client can switch back", () => {
      expect(pickActingOrganization("root", [root(), membership("alpha")]).isRoot).toBe(true);
    });

    it("matches on the key exactly — no case-folding, no prefix", () => {
      const memberships = [root(), membership("alpha")];
      expect(() => pickActingOrganization("ALPHA", memberships)).toThrow();
      expect(() => pickActingOrganization("alph", memberships)).toThrow();
    });
  });
});

/** The thrown `AppError`, typed enough to assert on without importing the class. */
function catchError(fn: () => unknown): { statusCode?: number; messageKey?: string } {
  try {
    fn();
  } catch (error) {
    return error as { statusCode?: number; messageKey?: string };
  }
  throw new Error("expected a refusal, and the call returned");
}
