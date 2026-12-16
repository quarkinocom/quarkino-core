import { describe, expect, it } from "vitest";
import {
  FORBIDDEN_PRESENTATION_KEYS,
  groupsOf,
  toFieldMetadata,
  type FieldMetadata,
} from "../../src/services/fields/metadata.js";
import { allFieldTypes } from "../../src/services/fields/registry.js";
import { SURFACE_TYPES } from "../../src/services/fields/surfaces.js";
import { resourceFieldMetadataSchema } from "../../src/models/fields/metadata.schemas.js";
import { Ajv } from "ajv";

/**
 * The one metadata shape (M35 T35.3a).
 *
 * The whole value of this contract is that there is exactly ONE of it. A
 * per-surface variation is a second screen the panel has to know about, and
 * five of them is the field system this milestone spent itself merging — so the
 * tests here are mostly about SAMENESS, not about any particular field.
 */

const SCHEMA_KEYS = Object.keys(
  (resourceFieldMetadataSchema.properties.fields.items as { properties: Record<string, unknown> })
    .properties,
);

describe("one shape, whatever the surface", () => {
  it("emits the same keys for a field on every surface (AC1)", () => {
    const emitted = new Set<string>();
    for (const [surface, typeKeys] of Object.entries(SURFACE_TYPES)) {
      for (const typeKey of typeKeys) {
        const metadata = toFieldMetadata({
          key: "probe",
          type: typeKey,
          label: "Probe",
          required: false,
          surface: surface as never,
        });
        emitted.add(Object.keys(metadata).sort().join(","));
      }
    }
    // One signature across 63 (surface, type) pairs. A surface that added or
    // dropped a key would show up here as a second entry.
    expect([...emitted]).toHaveLength(1);
  });

  it("emits nothing the OpenAPI contract does not declare", () => {
    const metadata = toFieldMetadata({ key: "p", type: "text", label: "P", required: true });
    // `additionalProperties: false` on the schema means an undeclared key would
    // be stripped at serialisation and silently vanish. Better to fail here.
    expect(Object.keys(metadata).sort()).toEqual([...SCHEMA_KEYS].sort());
  });

  it("resolves the same word to the surface's own type (D14)", () => {
    // `IMAGE` is a content image and a setting's asset id, and they are not the
    // same type. The metadata has to say which, or a panel renders the wrong
    // editor for one of them.
    expect(
      toFieldMetadata({ key: "i", type: "IMAGE", label: "I", required: false, surface: "content" })
        .type,
    ).toBe("image");
    expect(
      toFieldMetadata({ key: "i", type: "IMAGE", label: "I", required: false, surface: "setting" })
        .type,
    ).toBe("file");
  });

  it("reports a type nobody registered rather than hiding the field", () => {
    const orphan = toFieldMetadata({ key: "p", type: "invented", label: "P", required: false });
    // Omitting it would make the row invisible; a panel that renders nothing
    // for a named type is a visible problem somebody can act on.
    expect(orphan.type).toBe("invented");
    expect(orphan.valueSchema).toEqual({});
    expect(orphan.capabilities).toEqual({
      sortable: false,
      filterable: false,
      searchable: false,
      localisable: false,
    });
  });
});

/**
 * The committed contract (T34.5c AC5, T35.3a AC1).
 *
 * Written out rather than derived, on purpose: a snapshot computed from the
 * code agrees with the code by construction and would let a field be removed
 * silently. Removing one from the schema fails here NAMING it, which is the
 * whole point — this document is read by a panel that is not in this repository
 * and cannot be recompiled with it.
 */
const CONTRACT: readonly string[] = [
  "capabilities",
  // M58 added four, and they are listed here rather than derived for the reason
  // the block above gives: the panel reading this document is not in this
  // repository. Each answers a question the panel could not answer before —
  // when to show the field, which named set its shape came from, what it is
  // computed out of, and which group it belongs in.
  "computedFrom",
  "config",
  "control",
  "fieldSet",
  "group",
  "help",
  "key",
  "kind",
  "label",
  "readOnly",
  "required",
  "type",
  // M72 T72.3: the type is not installed here, because its module is off.
  "unavailable",
  "unique",
  "valueSchema",
  "visibleWhen",
];

const CONTRACT_CAPABILITIES: readonly string[] = [
  "filterable",
  "localisable",
  "searchable",
  "sortable",
];

describe("the committed contract", () => {
  it("still carries every field it promised (AC5)", () => {
    expect([...SCHEMA_KEYS].sort()).toEqual([...CONTRACT]);
  });

  it("emits exactly the contract, for a field of every registered type", () => {
    for (const type of allFieldTypes()) {
      const metadata = toFieldMetadata({
        key: "probe",
        type: type.key,
        label: type.label,
        required: false,
      });
      expect(Object.keys(metadata).sort(), type.key).toEqual([...CONTRACT]);
      expect(Object.keys(metadata.capabilities).sort(), type.key).toEqual([
        ...CONTRACT_CAPABILITIES,
      ]);
    }
  });

  it("validates against the shared schema, whichever surface built it", () => {
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(resourceFieldMetadataSchema);
    for (const surface of Object.keys(SURFACE_TYPES) as (keyof typeof SURFACE_TYPES)[]) {
      const fields = SURFACE_TYPES[surface].map((typeKey) =>
        toFieldMetadata({
          key: typeKey,
          type: typeKey,
          label: typeKey,
          required: false,
          surface,
        }),
      );
      // `groups` is built by the same helper the five emitters use rather than
      // hand-written here (M58 T58.7): a document assembled by hand agrees with
      // whatever this test happens to believe, and the thing under test is what
      // the emitters actually produce.
      const document = { surface, resource: "probe", fields, groups: groupsOf(fields) };
      // The schema is `additionalProperties: false` on the field object, so a
      // surface that snuck a key in fails here rather than having it stripped
      // at serialisation and vanish.
      expect(validate(document), `${surface}: ${ajv.errorsText(validate.errors)}`).toBe(true);
    }
  });
});

describe("the metadata carries no presentation (AC2)", () => {
  function scan(value: unknown, path: string, found: string[]): void {
    if (Array.isArray(value)) {
      value.forEach((item, i) => scan(item, `${path}[${i}]`, found));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_PRESENTATION_KEYS.includes(key)) found.push(`${path}.${key}`);
      scan(child, `${path}.${key}`, found);
    }
  }

  it("has no presentation key at any depth, including inside config", () => {
    // 🔴 This test was green for the whole life of the rule and could not have
    // failed (#1015). Its fixture was `config: { options: …, minLength: 2 }` —
    // no presentation key anywhere in it — so the recursive `scan` below, which
    // is correct, had nothing to find. It could not tell "the emitter strips
    // presentation" from "the emitter passes config through verbatim and my
    // input happened to be clean", and it was the second.
    //
    // A guard for a STRIPPING rule has to introduce the thing being stripped.
    // Every forbidden key goes into the config now, at the top level and nested
    // inside a sub-field's own config, because AC2 says "at any depth" and the
    // emitters that leaked were spreading a stored object wholesale.
    const presentation = Object.fromEntries(
      FORBIDDEN_PRESENTATION_KEYS.map((key) => [key, "loud"]),
    );
    const documents: FieldMetadata[] = allFieldTypes().map((type) =>
      toFieldMetadata({
        key: type.key,
        type: type.key,
        label: type.label,
        required: false,
        config: {
          options: [{ value: "a", label: "A" }],
          minLength: 2,
          ...presentation,
          subFields: [{ key: "inner", type: "text", config: { ...presentation } }],
        },
      }),
    );
    const found: string[] = [];
    scan(documents, "$", found);
    // A backend that owns the panel's appearance is a CMS nobody can restyle,
    // and one hint ("just the icon") is the whole slide.
    expect(found).toEqual([]);
  });

  it("keeps the rest of the config it was given", () => {
    // The control on the strip. Without it, a repair that answered `config: {}`
    // for everything would satisfy the rule above and would take `minLength`,
    // `options` and every other real constraint with it — which is the panel's
    // whole reason for reading this document.
    const metadata = toFieldMetadata({
      key: "p",
      type: "select",
      label: "P",
      required: false,
      config: {
        options: [{ value: "a", label: "A" }],
        minLength: 2,
        icon: "star",
        subFields: [{ key: "inner", type: "text", config: { maxLength: 9, width: "half" } }],
      },
    });
    const config = metadata.config as Record<string, unknown>;
    expect(config.options).toEqual([{ value: "a", label: "A" }]);
    expect(config.minLength).toBe(2);
    expect(config).not.toHaveProperty("icon");
    const inner = (config.subFields as { config: Record<string, unknown> }[])[0]!.config;
    expect(inner.maxLength).toBe(9);
    expect(inner).not.toHaveProperty("width");
  });

  it("keeps `control`, which is the author's choice and not the panel's", () => {
    const metadata = toFieldMetadata({
      key: "p",
      type: "select",
      label: "P",
      required: false,
      control: "radio",
    });
    expect(metadata.control).toBe("radio");
    expect(FORBIDDEN_PRESENTATION_KEYS).not.toContain("control");
  });

  it("declares every type's own capabilities as a ceiling, not a promise", () => {
    for (const type of allFieldTypes()) {
      const metadata = toFieldMetadata({
        key: type.key,
        type: type.key,
        label: type.label,
        required: false,
      });
      // Whether a particular RESOURCE offers the sort is decided by its list
      // contract (#544), which T35.3b reads rather than restates.
      expect(Object.keys(metadata.capabilities).sort()).toEqual([
        "filterable",
        "localisable",
        "searchable",
        "sortable",
      ]);
    }
  });
});
