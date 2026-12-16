import { describe, expect, it } from "vitest";
import { defineFieldType } from "../../src/services/fields/define.js";
import {
  buildRegistryForTests,
  allFieldTypes,
  getFieldType,
  surfacesForType,
} from "../../src/services/fields/registry.js";
import { surfaceAccepts } from "../../src/services/fields/registry.js";
import { SURFACE_TYPES } from "../../src/services/fields/surfaces.js";
import { validateFieldValue, isEmptyInput } from "../../src/services/fields/validate.js";
import {
  FIELD_KINDS,
  FIELD_SURFACES,
  type FieldSurface,
  type FieldTypeDefinition,
} from "../../src/services/fields/types.js";
import { withoutComments as stripComments } from "../endpoint/_meta/org-scope-predicates.js";
import { expectRegistry } from "../helpers/registry-expect.js";

/**
 * The field-type registry and its boot guards (M35 T35.1b).
 *
 * The registry is the mechanism; the nineteen types are the content, and they
 * arrive in T35.1c. So everything here is asserted against deliberately-broken
 * fixtures — which is what the task's DoD asks for, and what the widget
 * registry's own tests do.
 *
 * What is being guarded is a class of mistake that would otherwise be silent: a
 * type that accepts everything because it forgot to validate, a second type
 * quietly winning a key, an allow-list naming a type nobody wrote.
 */

const valid = (over: Partial<FieldTypeDefinition> = {}): FieldTypeDefinition =>
  defineFieldType({
    key: "example",
    label: "Example",
    kind: "string",
    strictness: "coercing",
    onEmpty: "null",
    valueSchema: { type: "string" },
    // Required since M45 T45.1b/T45.2b — a type that has not said what a
    // duplicate does with its value, or whether it may leave the system,
    // cannot be registered.
    copyBehaviour: "value",
    translatability: "text",
    validate: (_spec, raw) => ({ ok: true, value: String(raw) }),
    ...over,
  });

/** The kernel's field types, by key (M72 T72.8). */
const KERNEL_FIELD_TYPES = [
  "album",
  "boolean",
  "date",
  "email",
  "file",
  "gallery",
  "group",
  "image",
  "multiselect",
  "number",
  "phone",
  "reference",
  "richtext",
  "select",
  "taxonomy",
  "text",
  "textarea",
  "url",
  "video",
];

describe("a definition that would fail silently fails at load instead (AC3)", () => {
  it("refuses a type with no validate()", () => {
    expect(() => valid({ validate: undefined as never })).toThrow(/declares no validate/);
  });

  it("refuses a type with no valueSchema, and says why that matters", () => {
    // Not pedantry: a type with no schema can be validated but not described,
    // so the metadata contract would serve a field nothing can render.
    expect(() => valid({ valueSchema: {} })).toThrow(/could be validated but not described/);
  });

  it("refuses an unknown kind, strictness or empty policy", () => {
    expect(() => valid({ kind: "quantum" as never })).toThrow(/unknown kind/);
    expect(() => valid({ strictness: "relaxed" as never })).toThrow(/unknown strictness/);
    expect(() => valid({ onEmpty: "whatever" as never })).toThrow(/unknown onEmpty/);
  });

  it("refuses a malformed key and an empty label", () => {
    expect(() => valid({ key: "NotAKey" })).toThrow(/lower snake_case/);
    expect(() => valid({ key: "two.segments" })).toThrow(/lower snake_case/);
    expect(() => valid({ label: "  " })).toThrow(/needs a label/);
  });

  it("refuses an unknown resolver and a malformed controls list", () => {
    expect(() => valid({ needs: ["telepathy"] as never })).toThrow(/unknown resolver/);
    expect(() => valid({ controls: [] })).toThrow(/empty controls list/);
    expect(() => valid({ controls: ["radio", "radio"] })).toThrow(/lists a control twice/);
  });

  it("accepts a well-formed one, so the refusals above are the RULES", () => {
    const def = valid({ needs: ["assets"], controls: ["radio", "select"] });
    expect(def.key).toBe("example");
    // Frozen, like every other definition in this codebase.
    expect(Object.isFrozen(def)).toBe(true);
  });
});

describe("the registry's own guards (AC1, AC2)", () => {
  it("refuses two types sharing a key, and names both", () => {
    const first = valid({ label: "First" });
    const second = valid({ label: "Second" });
    // "Duplicate key" without the contributors sends somebody grepping.
    expect(() => buildRegistryForTests([first, second], {})).toThrow(
      /"First" and again as "Second"/,
    );
  });

  it("refuses a surface that allows a type nobody registered", () => {
    expect(() => buildRegistryForTests([valid()], { form: ["example", "telepathy"] })).toThrow(
      /Surface "form" allows field type "telepathy"/,
    );
  });

  it("accepts an allow-list whose every name resolves", () => {
    const registry = buildRegistryForTests([valid()], { form: ["example"] });
    expect(registry.get("example")?.label).toBe("Example");
  });
});

describe("the allow-lists reproduce today's four enums (AC2, T35.1d data)", () => {
  it("gives every surface a list, and every list a type", () => {
    for (const surface of FIELD_SURFACES) {
      expect(SURFACE_TYPES[surface].length, surface).toBeGreaterThan(0);
      // No surface may list the same type twice — a set, not a bag.
      expect(new Set(SURFACE_TYPES[surface]).size, surface).toBe(SURFACE_TYPES[surface].length);
    }
  });

  it("keeps each existing surface to exactly the members of its enum", () => {
    // Read from `docs/field-registry.md`, which read them from the schema:
    // 16 content, 11 form (RADIO folds into select, CHECKBOX into boolean → 10),
    // 6 spec, 9 setting. Unification is not a licence to widen. The members,
    // not the sizes (M72 T72.8): a type swapped for another is a widening too.
    const sorted = (surface: FieldSurface) => [...SURFACE_TYPES[surface]].sort();
    expect(sorted("content")).toEqual([
      "album",
      "boolean",
      "date",
      "gallery",
      "group",
      "image",
      "multiselect",
      "number",
      "reference",
      "richtext",
      "select",
      "taxonomy",
      "text",
      "textarea",
      "url",
      "video",
    ]);
    expect(sorted("form")).toEqual([
      "boolean",
      "date",
      "email",
      "file",
      "multiselect",
      "number",
      "phone",
      "select",
      "text",
      "textarea",
    ]);
    // Seven, not six: `group` was added deliberately in T35.2b so a spec row can
    // carry more than one typed value — the milestone's one WIDENING, asked for
    // by its own AC5 rather than arrived at by accident.
    expect(sorted("spec")).toEqual([
      "boolean",
      "group",
      "multiselect",
      "number",
      "select",
      "text",
      "textarea",
    ]);
    expect(sorted("setting")).toEqual([
      "boolean",
      "email",
      "file",
      "number",
      "phone",
      "select",
      "text",
      "textarea",
      "url",
    ]);
  });

  it("does not let a public form declare a reference or an album", () => {
    // The whole reason a shared vocabulary needs an allow-list.
    for (const forbidden of ["reference", "album", "gallery", "richtext", "taxonomy", "group"]) {
      expect(surfaceAccepts("form", forbidden), forbidden).toBe(false);
      expect(surfaceAccepts("profile", forbidden), forbidden).toBe(false);
    }
  });

  it("covers every type in the union between them", () => {
    const covered = new Set(FIELD_SURFACES.flatMap((s) => SURFACE_TYPES[s]));
    // Nineteen — twenty-one names minus RADIO and CHECKBOX, which are controls.
    expect([...covered].sort()).toEqual(KERNEL_FIELD_TYPES);
    expect(covered.has("radio")).toBe(false);
    expect(covered.has("checkbox")).toBe(false);
  });

  it("reads the allow-list the other way, too", () => {
    expect(surfacesForType("text")).toEqual([...FIELD_SURFACES]);
    expect(surfacesForType("album")).toEqual(["content"]);
    // `setting` is there because a setting's IMAGE is a `file`, not content's
    // `image`: it stores a bare asset id in a scalar column (D14).
    expect(surfacesForType("file").sort()).toEqual(["form", "profile", "setting"]);
    expect(surfacesForType("image").sort()).toEqual(["content", "profile"]);
  });
});

describe("the entry point has no idea what a surface is (AC6)", () => {
  it("takes no surface, and reads none", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/services/fields/validate.ts", "utf8");
    // Comments stripped first: the rule is about CODE. The doc comment above
    // this engine explains at length that there is no surface in it, and a rule
    // that failed on the explanation would be a rule against writing one down.
    const code = stripComments(source);
    // The engine is shared only while nothing inside it asks who is calling.
    // Asserted over the source because a branch added later would still pass
    // every behavioural test, one surface at a time.
    expect(code).not.toMatch(/surface/i);
    // Not vacuous — the stripping must leave the real code behind.
    expect(code).toMatch(/export function validateFieldValue/);
  });

  it("refuses a spec naming a type nobody registered", () => {
    const outcome = validateFieldValue({ key: "a", label: "A", type: "telepathy" }, "x");
    // Refused rather than skipped: skipping would let a broken definition
    // quietly accept anything.
    expect(outcome).toMatchObject({ ok: false, messageKey: "field.unknown_type" });
  });

  it("answers the empty case itself, per the type's declared policy", () => {
    // Three of the four current validators answer this differently at the top
    // of their own loop. Doing it once is most of what "one engine" means.
    const registryless = { key: "a", label: "A", type: "example" };
    expect(isEmptyInput("")).toBe(true);
    expect(isEmptyInput([])).toBe(true);
    expect(isEmptyInput(false)).toBe(false);
    expect(isEmptyInput(0)).toBe(false);
    // With no types registered yet, an empty value still resolves through the
    // unknown-type refusal rather than crashing.
    expect(validateFieldValue(registryless, "")).toMatchObject({ ok: false });
  });
});

describe("the module is shaped like the registries beside it (AC5)", () => {
  it("exports the same surface every other registry here exports", () => {
    // `defineX` / `getX` / `hasX` / the list — the shape `defineDashboardWidget`,
    // `defineNotificationEvent` and `definePreference` all share.
    expect(typeof defineFieldType).toBe("function");
    expect(typeof getFieldType).toBe("function");
    expect(Array.isArray(allFieldTypes())).toBe(true);
  });

  it("declares its kinds and surfaces as closed sets", () => {
    expect(FIELD_KINDS).toContain("structured");
    expect(FIELD_SURFACES).toContain("profile");
    expect(new Set(FIELD_KINDS).size).toBe(FIELD_KINDS.length);
  });

  it("holds the nineteen, and every allow-listed name resolves", () => {
    // Twenty-one names, minus RADIO and CHECKBOX, which are controls. By key
    // (M72 T72.8): a module's field type changes nothing here, and a kernel
    // type swapped for another is named with it.
    expectRegistry(allFieldTypes(), { slot: "fieldTypes", kernel: KERNEL_FIELD_TYPES });
    for (const surface of FIELD_SURFACES) {
      for (const key of SURFACE_TYPES[surface]) {
        expect(getFieldType(key), `${surface} → ${key}`).toBeDefined();
      }
    }
  });

  it("gives every type a value schema and a real validator", () => {
    for (const type of allFieldTypes()) {
      expect(Object.keys(type.valueSchema).length, type.key).toBeGreaterThan(0);
      expect(typeof type.validate, type.key).toBe("function");
      expect(Object.isFrozen(type), type.key).toBe(true);
    }
  });
});
