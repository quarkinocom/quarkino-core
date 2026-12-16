import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/generated/prisma/client.js";
import type { Capability, CapabilitySet } from "../../src/services/authz/capabilities.js";
import {
  PUBLIC_VIEWER,
  mayViewRecord,
  seesRestrictedEntries,
  sqlFor,
  whereFor,
  type Viewer,
} from "../../src/services/authz/visibility.js";

/**
 * The visibility rule on its own (M33 T33.3b). The channel tests prove each
 * read path asks the question; this proves the answer is right.
 */

const caps = (...list: Capability[]): CapabilitySet => new Set(list);

const admin = (roleIds: string[], ...list: Capability[]): Viewer => ({
  kind: "admin",
  roleIds,
  capabilities: caps(...list),
});

/** The rendered SQL text, so the predicate can be asserted rather than eyeballed. */
const sqlText = (viewer: Viewer) => sqlFor(viewer).sql.replace(/\s+/g, " ").trim();

describe("visibility rule", () => {
  describe("an empty list means no restriction (AC5)", () => {
    it("is visible to the public", () => {
      expect(mayViewRecord(PUBLIC_VIEWER, [])).toBe(true);
    });

    it("is visible to an admin holding no roles at all", () => {
      expect(mayViewRecord(admin([]), [])).toBe(true);
    });
  });

  describe("a restricted row", () => {
    it("reaches a holder of one of its roles", () => {
      expect(mayViewRecord(admin(["r_editor"]), ["r_editor"])).toBe(true);
    });

    it("does not reach an admin holding some other role (AC1)", () => {
      expect(mayViewRecord(admin(["r_support"]), ["r_editor"])).toBe(false);
    });

    it("does not reach the public, whatever its publish status (AC2)", () => {
      expect(mayViewRecord(PUBLIC_VIEWER, ["r_editor"])).toBe(false);
    });

    it("needs only ONE of the listed roles, not all of them", () => {
      expect(mayViewRecord(admin(["r_support"]), ["r_editor", "r_support"])).toBe(true);
    });
  });

  describe("the install tier", () => {
    it("sees a restricted row it holds no role for", () => {
      expect(mayViewRecord(admin(["r_support"], "instance:manage"), ["r_editor"])).toBe(true);
    });

    it("is the only capability that bypasses — content:manage does not", () => {
      expect(seesRestrictedEntries(admin(["r_support"], "content:manage"))).toBe(false);
      expect(seesRestrictedEntries(admin([], "instance:manage"))).toBe(true);
    });

    it("cannot be reached by the public, which holds no capabilities at all", () => {
      expect(seesRestrictedEntries(PUBLIC_VIEWER)).toBe(false);
    });
  });

  describe("a stale role id restricts, never widens", () => {
    it("keeps the row hidden when nobody holds the listed role any more", () => {
      // `r_deleted` no longer exists, so no viewer's role list contains it.
      expect(mayViewRecord(admin(["r_editor", "r_support"]), ["r_deleted"])).toBe(false);
      // …and the install tier is how it is recovered.
      expect(mayViewRecord(admin([], "instance:manage"), ["r_deleted"])).toBe(true);
    });
  });

  describe("the where fragment goes in the QUERY", () => {
    it("narrows the public to unrestricted, non-template rows rather than contributing nothing", () => {
      // The template exclusion (M52 T52.8) rides here because a template is
      // invisible to the public on the same terms a restricted row is. Its real
      // guarantee is `entries_template_never_published`, which no read can
      // bypass; this clause covers a public read that composes the helper
      // without also filtering on the status.
      expect(whereFor(PUBLIC_VIEWER)).toEqual({
        visibleToRoleIds: { isEmpty: true },
        isTemplate: false,
      });
    });

    it("does NOT hide templates from an admin holding no roles", () => {
      // The narrowing is otherwise identical, and the difference is the point:
      // the back-office list exists to show templates (T52.8 AC 7), so an
      // exclusion applied to every viewer would make the feature unreachable
      // from the one surface it is for.
      expect(whereFor(admin([]))).toEqual({ visibleToRoleIds: { isEmpty: true } });
    });

    it("admits unrestricted rows OR the ones the roles reach", () => {
      expect(whereFor(admin(["r_editor"]))).toEqual({
        OR: [
          { visibleToRoleIds: { isEmpty: true } },
          { visibleToRoleIds: { hasSome: ["r_editor"] } },
        ],
      });
    });

    it("contributes nothing for the install tier, so its query is unchanged", () => {
      expect(whereFor(admin(["r_x"], "instance:manage"))).toEqual({});
    });
  });

  describe("the raw-SQL form says the same thing", () => {
    it("restricts the public to the empty array", () => {
      expect(sqlText(PUBLIC_VIEWER)).toBe(`"visible_to_role_ids" = '{}'`);
    });

    it("uses the overlap operator the GIN index serves", () => {
      expect(sqlText(admin(["r_editor"]))).toContain("&&");
      expect(sqlFor(admin(["r_editor"])).values).toEqual([["r_editor"]]);
    });

    it("is TRUE for the install tier, so a caller can AND it in unconditionally", () => {
      expect(sqlText(admin([], "instance:manage"))).toBe("TRUE");
    });

    it("takes the column name from the caller, for a joined or aliased query", () => {
      expect(sqlFor(PUBLIC_VIEWER, Prisma.raw(`e."visible_to_role_ids"`)).sql).toContain(
        `e."visible_to_role_ids"`,
      );
    });
  });
});
