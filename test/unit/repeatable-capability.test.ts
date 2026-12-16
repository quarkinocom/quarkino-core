import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  ITEM_KEY,
  MAX_ITEM_DEPTH,
  itemDepthExceeded,
  itemFieldSpecs,
  validateRepeatable,
} from "../../src/services/fields/capabilities/repeatable.js";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import { defineFieldType } from "../../src/services/fields/define.js";
import type { FieldSpec, FieldTypeDefinition } from "../../src/services/fields/types.js";

/**
 * The repeatable field-set, lifted out of GROUP (M35 T35.2a).
 *
 * GROUP's own tests are the regression net and they are UNMODIFIED — if they
 * had needed editing, the extraction changed behaviour and the extraction is
 * what would be wrong. What this file adds is the part GROUP never had: a type
 * that is not GROUP declaring the same behaviour, and items that survive being
 * reordered.
 */

const EMPTY_RESOLUTION = { assetKinds: new Map(), referenceTypes: new Map() };

/** The engine's own context, so a nested set resolves through the real one. */
function context(depth = 0) {
  return {
    resolution: EMPTY_RESOLUTION,
    depth,
    validateChild: validateFieldValue,
  };
}

function setSpec(over: Partial<FieldSpec> = {}): FieldSpec {
  return {
    key: "faqs",
    label: "FAQs",
    type: "group",
    config: {
      subFields: [
        { key: "q", label: "Question", type: "text", required: true },
        { key: "a", label: "Answer", type: "text" },
      ],
    },
    ...over,
  };
}

describe("any type may declare it, with no type-specific code (AC5)", () => {
  /**
   * A type that is not GROUP, defined here and never registered. If the
   * capability needed to know what it was validating, this could not exist.
   */
  const testimonials: FieldTypeDefinition = defineFieldType({
    key: "testimonials",
    label: "Testimonials",
    kind: "structured",
    strictness: "coercing",
    onEmpty: "null",
    // Required since M45 T45.1b/T45.2b.
    copyBehaviour: "value",
    translatability: "structured",
    valueSchema: { type: "array", items: { type: "object", additionalProperties: true } },
    validate: (spec, raw, ctx) => validateRepeatable(spec, raw, ctx, { keyed: true }),
  });

  it("validates a list of typed items it has never heard of", () => {
    const spec = setSpec({ type: "testimonials" });
    const result = testimonials.validate(
      spec,
      [
        { [ITEM_KEY]: "one", q: "Why?", a: "Because" },
        { [ITEM_KEY]: "two", q: "How?" },
      ],
      context(),
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.value).toEqual([
      { [ITEM_KEY]: "one", q: "Why?", a: "Because" },
      { [ITEM_KEY]: "two", q: "How?", a: null },
    ]);
  });

  it("names the failing item AND the field inside it (AC4)", () => {
    const spec = setSpec({ type: "testimonials" });
    const result = testimonials.validate(
      spec,
      [
        { [ITEM_KEY]: "one", q: "Why?" },
        { [ITEM_KEY]: "two", a: "no question" },
      ],
      context(),
    );
    expect(result.ok).toBe(false);
    // The path carries both halves, and the message is a key rather than a
    // sentence — an operator fixing a twenty-item form needs to be told which
    // item, not merely that one of them is wrong.
    expect(result.ok === false && Object.keys(result.children ?? {})).toEqual(["[1].q"]);
    expect(result.ok === false && result.children?.["[1].q"]?.messageKey).toBe("field.required");
  });

  it("holds no knowledge of any particular type", () => {
    const source = readFileSync(
      new URL("../../src/services/fields/capabilities/repeatable.ts", import.meta.url),
      "utf8",
    ).replace(/\/\*\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    // Names in the prose are the point of the prose; a name in the CODE would
    // mean the capability is still GROUP wearing a different hat.
    for (const name of ["group", "album", "gallery", "GROUP", "ALBUM"]) {
      expect(source, `mentions "${name}"`).not.toContain(name);
    }
  });
});

describe("items keep their identity when they move (AC2)", () => {
  const keyed = (spec: FieldSpec, raw: unknown) =>
    validateRepeatable(spec, raw, context(), { keyed: true });

  it("preserves the caller's key, whatever the order", () => {
    const spec = setSpec();
    const first = keyed(spec, [
      { [ITEM_KEY]: "alpha", q: "One" },
      { [ITEM_KEY]: "beta", q: "Two" },
    ]);
    const reordered = keyed(spec, [
      { [ITEM_KEY]: "beta", q: "Two" },
      { [ITEM_KEY]: "alpha", q: "One" },
    ]);
    expect(first.ok && (first.value as Record<string, unknown>[]).map((i) => i[ITEM_KEY])).toEqual([
      "alpha",
      "beta",
    ]);
    // Position changed; identity did not. Without this, a reorder plus an edit
    // is indistinguishable from deleting both items and creating two others.
    expect(
      reordered.ok && (reordered.value as Record<string, unknown>[]).map((i) => i[ITEM_KEY]),
    ).toEqual(["beta", "alpha"]);
  });

  it("refuses an item with no key, and two items sharing one", () => {
    const spec = setSpec();
    const missing = keyed(spec, [{ q: "One" }]);
    expect(missing.ok === false && missing.children?.["[0]"]?.messageKey).toBe(
      "field.item_set.key_required",
    );

    const repeated = keyed(spec, [
      { [ITEM_KEY]: "same", q: "One" },
      { [ITEM_KEY]: "same", q: "Two" },
    ]);
    expect(repeated.ok === false && repeated.children?.["[1]"]?.messageKey).toBe(
      "field.item_set.key_duplicate",
    );
  });

  it("mints nothing — the key is the caller's, because validate is pure", () => {
    const spec = setSpec();
    const once = keyed(spec, [{ [ITEM_KEY]: "alpha", q: "One" }]);
    const twice = keyed(spec, [{ [ITEM_KEY]: "alpha", q: "One" }]);
    // A validator that generated an id would answer differently for the same
    // input, which is the property that makes the whole engine testable.
    expect(JSON.stringify(once)).toBe(JSON.stringify(twice));
  });

  it("leaves an unkeyed field-set exactly as it was (AC1)", () => {
    const spec = setSpec();
    const result = validateRepeatable(spec, [{ q: "One", a: "Two" }], context());
    expect(result.ok && result.value).toEqual([{ q: "One", a: "Two" }]);
  });
});

describe("the nesting cap is enforced where the definition is written (AC3)", () => {
  it("counts declared depth without needing a value", () => {
    const oneLevel = [{ key: "a", type: "text" }];
    const twoLevels = [{ key: "a", type: "group", config: { subFields: oneLevel } }];
    const threeLevels = [{ key: "a", type: "group", config: { subFields: twoLevels } }];
    expect(itemDepthExceeded(oneLevel)).toBe(false);
    expect(itemDepthExceeded(twoLevels)).toBe(false);
    expect(itemDepthExceeded(threeLevels)).toBe(true);
    expect(MAX_ITEM_DEPTH).toBe(2);
  });

  it("still refuses a value that nests deeper than the cap", () => {
    const spec = setSpec({
      config: {
        subFields: [{ key: "inner", label: "Inner", type: "group", config: { subFields: [] } }],
      },
    });
    const tooDeep = validateRepeatable(spec, [{ inner: [{}] }], context(1), {
      maxDepth: MAX_ITEM_DEPTH,
    });
    expect(tooDeep.ok).toBe(false);
  });

  it("reads a sub-field spec defensively — it is stored JSON", () => {
    // A definition edited by hand, or written before a column existed, must
    // degrade rather than throw.
    const spec = setSpec({
      config: { subFields: [null, 7, { key: 5 }, { key: "ok", type: "text" }] },
    });
    const specs = itemFieldSpecs(spec);
    expect(specs.map((s) => s.key)).toEqual(["", "ok"]);
  });
});
