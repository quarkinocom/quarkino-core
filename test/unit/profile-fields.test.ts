import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  toFieldSpec,
  validateProfileValues,
} from "../../src/services/user/profile-fields/values.js";
import {
  effectiveFields,
  isPresent,
  isRequiredFor,
  PROFILE_SURFACES,
  type ProfileSurface,
} from "../../src/services/user/profile-fields/effective.js";
import { assertProfileFieldConfig } from "../../src/services/user/profile-fields/config-validation.js";
import {
  assertIndexableKey,
  isIndexableKey,
  uniqueIndexName,
} from "../../src/services/user/profile-fields/unique-index.js";
import { SURFACE_TYPES } from "../../src/services/fields/surfaces.js";
import type { ProfileFieldDefinition } from "../../src/generated/prisma/client.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * Profile fields, the fifth surface (M35 T34.5a).
 *
 * This file is where the milestone's central claim is either true or not.
 * Profile fields are the first surface with no legacy enum and no validator of
 * their own, so if the registry is genuinely shared then declaring a date field
 * gets the date rule, declaring a select gets the option rule, and nothing in
 * `src/services/user/profile-fields/` knows what either of those is.
 *
 * T34.5a AC1 puts it as the anti-Quark assertion: "if it needs field-specific
 * code, the design is wrong."
 */

function definition(over: Partial<ProfileFieldDefinition> = {}): ProfileFieldDefinition {
  return {
    id: "pf1",
    key: "national_id",
    type: "text",
    label: "National ID",
    helpText: null,
    placeholder: null,
    config: null,
    isRequired: false,
    isUnique: false,
    isSearchable: false,
    groupKey: null,
    involvedRoleIds: [],
    requiredRoleIds: [],
    surfaces: [],
    sortOrder: 0,
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  } as ProfileFieldDefinition;
}

/** The write path's two steps as one call: resolve the set, then validate. */
function check(
  definitions: ProfileFieldDefinition[],
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
  roleIds: string[] = [],
  surface: ProfileSurface = "profile",
) {
  const effective = effectiveFields(definitions, new Set(roleIds), surface);
  return validateProfileValues(definitions, effective, existing, patch);
}

describe("profile values are validated by the registry and nothing else", () => {
  it("gets each type's rules from its declaration alone", () => {
    const definitions = [
      definition({ key: "born", type: "date" }),
      definition({ key: "contact", type: "email" }),
      definition({ key: "size", type: "select", config: { options: [{ value: "s" }] } }),
      definition({ key: "count", type: "number" }),
    ];
    const bad = check(
      definitions,
      {},
      {
        born: "3/4/2020",
        contact: "not-an-address",
        size: "xl",
        count: "seven",
      },
    );
    expect(Object.keys(bad.errors).sort()).toEqual(["born", "contact", "count", "size"]);

    const good = check(
      definitions,
      {},
      {
        born: "2026-08-27",
        contact: "  VIP@Example.COM ",
        size: "s",
        count: "7",
      },
    );
    expect(good.errors).toEqual({});
    // Each coercion is the registry's, applied without this surface asking for
    // it: the date kept whole, the address lower-cased, the string made a number.
    expect(good.metadata).toEqual({
      born: "2026-08-27",
      contact: "vip@example.com",
      size: "s",
      count: 7,
    });
  });

  it("checks `required` against the merged bag, not against the patch", () => {
    const definitions = [definition({ key: "national_id", isRequired: true })];
    const stored = { national_id: "AB123" };

    // A patch that says nothing about it is not an attempt to clear it.
    const untouched = check(definitions, stored, { other: 1 });
    expect(untouched.errors).toEqual({});
    expect(untouched.metadata.national_id).toBe("AB123");

    // Clearing it explicitly is.
    const cleared = check(definitions, stored, { national_id: "" });
    expect(cleared.errors.national_id).toMatch(/required/i);
  });

  it("leaves undeclared keys exactly as they were", () => {
    const definitions = [definition({ key: "national_id" })];
    const result = check(definitions, { legacy: "kept" }, { adhoc: { a: 1 } });
    expect(result.errors).toEqual({});
    // `users.metadata` has been a free-form bag since the first migration and
    // both write paths shallow-merge into it. Declared keys are validated; the
    // rest are stored as they always were. The effective-set rule is T34.5b.
    expect(result.metadata).toEqual({ legacy: "kept", adhoc: { a: 1 } });
  });

  it("refuses a definition whose type the profile surface does not accept", () => {
    // Unreachable through the API — the write guard and the request schema both
    // refuse it — so this is about a row that predates the guard or was written
    // straight to the database.
    const definitions = [definition({ key: "hero", type: "album" })];
    const result = check(definitions, {}, { hero: ["a1"] });
    // Rendered here rather than left as a key (#1099): the refusal this ends
    // up in is thrown with the generic banner and no params, so
    // `field.not_on_surface` — which interpolates `{type}` and `{surface}` —
    // could never bind. Asserting the sentence asserts the binding.
    expect(result.errors.hero).toBe('A "album" field cannot be used on the profile surface.');
    expect(SURFACE_TYPES.profile).not.toContain("album");
  });

  it("declares no surface-specific reading of a value", () => {
    const spec = toFieldSpec(definition({ key: "born", type: "date" }), true);
    expect(spec.type).toBe("date");
    expect(spec.required).toBe(true);
    // `null` rather than `omit`: metadata is shallow-merged, so omitting the key
    // would leave the previous answer in place and make clearing impossible.
    expect(spec.onEmpty).toBe("null");
  });
});

describe("presence and obligation are two decisions, not one", () => {
  const ACCOUNTANT = "role_acc";
  const CONTRACTOR = "role_con";

  it("shows a field to nobody outside its roles, and to everybody when it names none", () => {
    const everyone = definition({ key: "nickname" });
    const narrowed = definition({ key: "vat", involvedRoleIds: [ACCOUNTANT] });
    expect(isPresent(everyone, new Set(), "profile")).toBe(true);
    expect(isPresent(narrowed, new Set(), "profile")).toBe(false);
    expect(isPresent(narrowed, new Set([ACCOUNTANT]), "profile")).toBe(true);
    expect(isPresent(narrowed, new Set([CONTRACTOR]), "profile")).toBe(false);
  });

  it("requires it of the strictest role the person holds (AC1)", () => {
    // Present for one role, required of another. Somebody holding both must
    // answer: obligation is the union, which is what "strictest wins" means
    // when the only two answers are yes and no.
    const field = definition({
      key: "vat",
      involvedRoleIds: [CONTRACTOR],
      requiredRoleIds: [ACCOUNTANT],
    });
    expect(isRequiredFor(field, new Set([CONTRACTOR]))).toBe(false);
    expect(isRequiredFor(field, new Set([ACCOUNTANT]))).toBe(true);
    expect(isRequiredFor(field, new Set([CONTRACTOR, ACCOUNTANT]))).toBe(true);

    const both = effectiveFields([field], new Set([CONTRACTOR, ACCOUNTANT]), "profile");
    expect(both).toHaveLength(1);
    expect(both[0]!.required).toBe(true);
  });

  it("keeps `isRequired` meaning 'of everyone', beside the role set", () => {
    const field = definition({ key: "vat", isRequired: true, requiredRoleIds: [ACCOUNTANT] });
    // One sentence — `isRequired` OR a held role — so there is no ambiguity
    // about which knob wins when both are set.
    expect(isRequiredFor(field, new Set())).toBe(true);
  });

  it("stops requiring it the moment the role is gone (the recorded risk)", () => {
    const field = definition({ key: "vat", requiredRoleIds: [CONTRACTOR] });
    const asked = check([field], {}, { other: 1 }, [CONTRACTOR]);
    expect(asked.errors.vat).toMatch(/required/i);

    // The contractor's grant lapsed. Their next save must not be blocked by an
    // obligation nothing imposes any more — the requirement is read from the
    // roles held NOW, and `liveRoleIdsForUser` excludes an expired grant.
    const lapsed = check([field], {}, { other: 1 }, []);
    expect(lapsed.errors).toEqual({});
  });

  it("hides a field from a surface it does not name (AC3)", () => {
    const operatorOnly = definition({ key: "internal_note", surfaces: ["operator"] });
    expect(isPresent(operatorOnly, new Set(), "operator")).toBe(true);
    expect(isPresent(operatorOnly, new Set(), "profile")).toBe(false);
    // Empty means everywhere, which is what keeps T34.5a's definitions working
    // unchanged: narrowing a field is a deliberate act, not the default.
    expect(PROFILE_SURFACES.every((s) => isPresent(definition(), new Set(), s))).toBe(true);
  });

  it("refuses a question that was asked of somebody else (AC2)", () => {
    const operatorOnly = definition({ key: "internal_note", surfaces: ["operator"] });
    const asCustomer = check([operatorOnly], {}, { internal_note: "vip" }, [], "profile");
    // Not "unknown" — it IS a declared field, just not one they were asked, and
    // an operator debugging a form has to be able to tell those apart.
    expect(asCustomer.errors.internal_note).toBe("profile_field.not_asked");
    expect(asCustomer.metadata).not.toHaveProperty("internal_note");

    const asOperator = check([operatorOnly], {}, { internal_note: "vip" }, [], "operator");
    expect(asOperator.errors).toEqual({});
    expect(asOperator.metadata.internal_note).toBe("vip");
  });

  it("still lets an undeclared key through — it is nobody's question", () => {
    const narrowed = definition({ key: "vat", involvedRoleIds: [ACCOUNTANT] });
    const result = check([narrowed], {}, { adhoc: "kept" });
    expect(result.errors).toEqual({});
    expect(result.metadata.adhoc).toBe("kept");
  });
});

describe("a definition's config answers to its own type", () => {
  it("accepts what the type's schema describes and refuses what it does not", () => {
    expect(() => assertProfileFieldConfig("text", { minLength: 2 })).not.toThrow();
    expect(() => assertProfileFieldConfig("text", { minLength: "two" })).toThrow();
    expect(() =>
      assertProfileFieldConfig("select", { options: [{ value: "a", label: "A" }] }),
    ).not.toThrow();
    expect(() => assertProfileFieldConfig("select", { options: [{ label: "A" }] })).toThrow();
  });

  it("refuses config on a type that takes none", () => {
    // `email` declares no `configSchema`, so storing settings for it would
    // leave a key nothing ever reads.
    expect(() => assertProfileFieldConfig("email", {})).not.toThrow();
    expect(() => assertProfileFieldConfig("email", { minLength: 3 })).toThrow();
  });

  it("has no per-type branch of its own", () => {
    // The content surface answers this with a switch over sixteen enum values.
    // If this file ever grows one, the registry's `configSchema` stopped being
    // read and the milestone lost the argument.
    const source = readFileSync(
      new URL("../../src/services/user/profile-fields/config-validation.ts", import.meta.url),
      "utf8",
    );
    for (const typeKey of SURFACE_TYPES.profile) {
      expect(source, `names the type "${typeKey}"`).not.toContain(`"${typeKey}"`);
    }
  });
});

describe("a key reaches a statement as text, so it is checked as one", () => {
  it("accepts only lower-snake keys", () => {
    expect(isIndexableKey("national_id")).toBe(true);
    expect(isIndexableKey("id2")).toBe(true);
    expect(isIndexableKey("National_ID")).toBe(false);
    expect(isIndexableKey("2id")).toBe(false);
    expect(isIndexableKey("a".repeat(52))).toBe(false);
  });

  it("refuses anything that could close a quote or a statement", () => {
    // Neither the index name nor the JSON path takes a bind parameter, which is
    // why this is a boundary and not a tidiness rule.
    for (const hostile of ["id'); DROP TABLE users; --", 'id" ) ; --', "id\\", "id\u0000", ""]) {
      expect(isIndexableKey(hostile), hostile).toBe(false);
      expect(() => assertIndexableKey(hostile)).toThrow();
      expect(() => uniqueIndexName(hostile)).toThrow();
    }
  });

  it("names the index after the key, so it can be found again", () => {
    expect(uniqueIndexName("national_id")).toBe("users_profile_national_id_unique_idx");
  });
});
