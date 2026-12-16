import { describe, expect, it } from "vitest";
import { assertSurfaceAllows } from "../../src/services/fields/guard.js";
import { toRegistryKey, LEGACY_CONTROLS } from "../../src/services/fields/legacy.js";
import { SURFACE_TYPES } from "../../src/services/fields/surfaces.js";
import { FIELD_SURFACES } from "../../src/services/fields/types.js";
import { ValidationError } from "../../src/utils/app-error.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * A surface may only declare a type it accepts (M35 T35.1d).
 *
 * The four enums used to provide this physically — a form could not name
 * `REFERENCE` because `FormFieldType` had no such value. One vocabulary removes
 * that guarantee, and this is what puts it back.
 */

const refusal = (surface: Parameters<typeof assertSurfaceAllows>[0], type: string) => {
  try {
    assertSurfaceAllows(surface, type);
  } catch (error) {
    if (error instanceof ValidationError) return error;
    throw error;
  }
  throw new Error(`expected ${surface} to refuse ${type}`);
};

describe("the enums map onto registry keys", () => {
  it("lower-cases the ordinary ones and folds the two that are controls", () => {
    expect(toRegistryKey("TEXT")).toBe("text");
    expect(toRegistryKey("MULTISELECT")).toBe("multiselect");
    // Neither was ever a type. `RADIO` shares a `case` arm with `SELECT` in the
    // form validator, and `CHECKBOX` is a boolean drawn as a box.
    expect(toRegistryKey("RADIO")).toBe("select");
    expect(toRegistryKey("CHECKBOX")).toBe("boolean");
    expect(LEGACY_CONTROLS.RADIO).toBe("radio");
    expect(LEGACY_CONTROLS.CHECKBOX).toBe("checkbox");
  });

  it("passes a key that is already a key straight through", () => {
    // Safe on both sides of the migration, which is why one map can serve the
    // guard now and the migration later.
    expect(toRegistryKey("text")).toBe("text");
  });

  it("maps every value of all four enums onto a registered key", async () => {
    const schema = readSchemaSources();
    const { getFieldType } = await import("../../src/services/fields/registry.js");

    const unmapped: string[] = [];
    for (const name of ["ContentFieldType", "FormFieldType", "SpecKeyType", "SettingType"]) {
      const block = new RegExp(`^enum ${name} \\{([\\s\\S]*?)^\\}`, "m").exec(schema);
      expect(block, name).not.toBeNull();
      for (const line of block![1]!.split("\n")) {
        const value = line.trim().split(/\s+/)[0];
        if (!value || value.startsWith("//") || value.startsWith("@@")) continue;
        if (!getFieldType(toRegistryKey(value))) unmapped.push(`${name}.${value}`);
      }
    }
    // Read from the schema, so a value added to an enum and left unmapped fails
    // here rather than at migration time — the T35.1e AC5 property, made
    // mechanical.
    expect(unmapped, `unmapped enum values:\n  ${unmapped.join("\n  ")}`).toEqual([]);
  });
});

describe("a definition using a type its surface does not accept is refused (AC1, AC5)", () => {
  it("refuses a reference on a public form, naming both halves", () => {
    const error = refusal("form", "REFERENCE");
    expect(error.statusCode).toBe(422);
    expect(error.messageKey).toBe("field.not_on_surface");
    // Either half alone leaves somebody guessing: the type without the surface
    // reads as "this type is broken", the surface without the type as "this
    // screen is broken".
    expect(error.messageParams).toEqual({ type: "reference", surface: "form" });
    expect(error.fields.type).toBe("field.not_on_surface");
  });

  it("refuses the rest of the rich set on a form and on a profile", () => {
    for (const type of ["ALBUM", "GALLERY", "RICHTEXT", "TAXONOMY", "GROUP", "VIDEO"]) {
      expect(() => assertSurfaceAllows("form", type)).toThrow(ValidationError);
      expect(() => assertSurfaceAllows("profile", type)).toThrow(ValidationError);
    }
  });

  it("refuses a spec key that is not one of its six", () => {
    for (const type of ["EMAIL", "PHONE", "URL", "IMAGE", "DATE", "FILE"]) {
      expect(() => assertSurfaceAllows("spec", type)).toThrow(ValidationError);
    }
  });

  it("refuses a type nobody registered, separately from one that is out of place", () => {
    const error = refusal("content", "TELEPATHY");
    expect(error.messageKey).toBe("field.unknown_type");
  });

  it("names the field the caller sent, so a nested body points at the right key", () => {
    const error = refusal("form", "REFERENCE");
    expect(Object.keys(error.fields)).toEqual(["type"]);
    let scoped: ValidationError | undefined;
    try {
      assertSurfaceAllows("form", "REFERENCE", "fields[0].type");
    } catch (e) {
      scoped = e as ValidationError;
    }
    expect(Object.keys(scoped!.fields)).toEqual(["fields[0].type"]);
  });
});

describe("narrowing a list does not break what is already stored (AC4)", () => {
  it("leaves validation alone — the allow-list is a WRITE rule", async () => {
    const { validateFieldValue } = await import("../../src/services/fields/validate.js");
    // The state AC4 describes: a definition whose type its surface no longer
    // accepts. Reading and validating its values must go on working, because
    // the alternative is an operator narrowing a surface and silently breaking
    // every entry that used the type.
    const outcome = validateFieldValue(
      { key: "linked", label: "Linked", type: "reference" },
      "e1",
      { resolution: { assetKinds: new Map(), referenceTypes: new Map([["e1", "article"]]) } },
    );
    expect(outcome).toMatchObject({ ok: true, value: "e1" });
  });

  it("and the engine has no way to consult a list even if it wanted to", async () => {
    const { readFileSync } = await import("node:fs");
    const engine = readFileSync("src/services/fields/validate.ts", "utf8");
    // Not an accident of the current code: the engine does not import the
    // allow-list at all, so a narrowing cannot reach a stored value.
    expect(engine).not.toMatch(/surfaces\.js/);
  });
});

describe("everything a surface does accept, it accepts (AC2)", () => {
  it("takes every type on its own allow-list", () => {
    for (const surface of FIELD_SURFACES) {
      for (const key of SURFACE_TYPES[surface]) {
        expect(() => assertSurfaceAllows(surface, key), `${surface} → ${key}`).not.toThrow();
      }
    }
  });

  it("takes the legacy enum spellings too, which is what live definitions store", () => {
    // The guard runs before the migration retires the enums, so it must accept
    // `TEXT` as readily as `text`.
    expect(() => assertSurfaceAllows("content", "TEXT")).not.toThrow();
    expect(() => assertSurfaceAllows("form", "CHECKBOX")).not.toThrow();
    expect(() => assertSurfaceAllows("form", "RADIO")).not.toThrow();
    expect(() => assertSurfaceAllows("setting", "IMAGE")).not.toThrow();
  });

  it("widening a list is the only change needed to allow a type (AC3)", () => {
    // A form cannot take a URL today.
    expect(() => assertSurfaceAllows("form", "URL")).toThrow();
    // The content surface can, with no other difference between them — the
    // guard reads the list and nothing else.
    expect(() => assertSurfaceAllows("content", "URL")).not.toThrow();
  });
});
