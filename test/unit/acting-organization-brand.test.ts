import { describe, expect, it } from "vitest";
import {
  pickActingOrganization,
  type ActingOrganization,
} from "../../src/services/organization/acting-organization.js";
import { operatorScopeFor } from "../../src/services/helpdesk/core/operator-scope.js";
import type { ResolvedMembership } from "../../src/services/organization/membership.service.js";

/**
 * `ActingOrganization` is branded so that only `pickActingOrganization`, which
 * reads the caller's ACTIVE memberships, can make one (#182 C2). A function
 * that trusts it, as `operatorScopeFor` does, then cannot be handed an id or a
 * hand-built object. The `@ts-expect-error` lines below are the guard: without
 * the brand they compile, and `npm run typecheck` fails on the unused directive.
 */
describe("ActingOrganization is made only by pickActingOrganization (#182 C2)", () => {
  it("refuses a raw id or a hand-built object where an acting organisation is trusted", () => {
    const neverCalled = () => {
      // @ts-expect-error: an organisation id is not an acting organisation.
      void operatorScopeFor("user_1", "org_1", []);
      const sameFields = { id: "org_1", key: "acme", name: "Acme", isRoot: false, roleId: null };
      // @ts-expect-error: nor is an object with the same fields.
      void operatorScopeFor("user_1", sameFields, []);
      // @ts-expect-error: nor can one be declared directly.
      const handMade: ActingOrganization = {
        id: "org_1",
        key: "acme",
        name: "Acme",
        isRoot: false,
        roleId: null,
      };
      return handMade;
    };
    expect(typeof neverCalled).toBe("function");
  });

  it("carries the brand in its type only: the object has exactly the five fields", () => {
    const acting = pickActingOrganization("acme", [
      {
        organizationId: "org_1",
        organizationKey: "acme",
        organizationName: "Acme",
        isRoot: false,
        roleId: null,
        effective: "ACTIVE",
      } as unknown as ResolvedMembership,
    ]);
    expect(Object.keys(acting).sort()).toEqual(["id", "isRoot", "key", "name", "roleId"]);
  });
});
