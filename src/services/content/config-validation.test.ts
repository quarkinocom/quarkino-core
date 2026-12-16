import { describe, expect, it } from "vitest";
import { validateFieldConfig } from "./config-validation.js";

describe("validateFieldConfig", () => {
  it("requires options for SELECT/MULTISELECT and normalizes them", () => {
    expect(() => validateFieldConfig("SELECT", null)).toThrow();
    expect(() => validateFieldConfig("MULTISELECT", { options: [] })).toThrow();
    const cfg = validateFieldConfig("SELECT", {
      options: [{ value: "a", label: "A" }, { value: "b" }],
    });
    expect(cfg).toEqual({ options: [{ value: "a", label: "A" }, { value: "b" }] });
  });

  it("carries a SELECT's `facet: true`, stores `false` as nothing, and refuses the rest (#1286)", () => {
    const options = [{ value: "a" }];
    expect(validateFieldConfig("SELECT", { options, facet: true })).toEqual({
      options,
      facet: true,
    });
    expect(validateFieldConfig("SELECT", { options, facet: false })).toEqual({ options });
    const refusal = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as { messageKey?: string }).messageKey;
      }
      return "accepted";
    };
    expect(refusal(() => validateFieldConfig("MULTISELECT", { options, facet: true }))).toBe(
      "content.field_facet_single_choice",
    );
    expect(refusal(() => validateFieldConfig("SELECT", { options, facet: true }, 2))).toBe(
      "content.field_facet_nested",
    );
    expect(
      refusal(() => validateFieldConfig("SELECT", { options, facet: "yes" as unknown as boolean })),
    ).toBe("content.field_facet_not_boolean");
  });

  it("carries a SELECT's `variantOption: true`, stores `false` as nothing, and refuses the rest (M79 T79.1)", () => {
    const options = [{ value: "m" }, { value: "l" }];
    expect(validateFieldConfig("SELECT", { options, variantOption: true })).toEqual({
      options,
      variantOption: true,
    });
    expect(validateFieldConfig("SELECT", { options, variantOption: false })).toEqual({ options });
    const refusal = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as { messageKey?: string }).messageKey;
      }
      return "accepted";
    };
    expect(
      refusal(() => validateFieldConfig("MULTISELECT", { options, variantOption: true })),
    ).toBe("content.field_variant_single_choice");
    expect(refusal(() => validateFieldConfig("SELECT", { options, variantOption: true }, 2))).toBe(
      "content.field_variant_nested",
    );
    expect(
      refusal(() =>
        validateFieldConfig("SELECT", { options, variantOption: "yes" as unknown as boolean }),
      ),
    ).toBe("content.field_variant_not_boolean");
    // An axis may be a facet (M79 IDEA-79.1): the catalogue counts it on the variants.
    expect(validateFieldConfig("SELECT", { options, variantOption: true, facet: true })).toEqual({
      options,
      facet: true,
      variantOption: true,
    });
  });

  it("requires refContentTypeKey for REFERENCE", () => {
    expect(() => validateFieldConfig("REFERENCE", null)).toThrow();
    expect(validateFieldConfig("REFERENCE", { refContentTypeKey: "collection" })).toEqual({
      refContentTypeKey: "collection",
    });
  });

  it("requires sub-fields for GROUP and rejects nesting past depth 2", () => {
    expect(() => validateFieldConfig("GROUP", { subFields: [] })).toThrow();

    const ok = validateFieldConfig("GROUP", {
      subFields: [{ key: "q", type: "TEXT", required: true }],
    });
    expect(ok?.subFields?.[0]).toMatchObject({ key: "q", type: "TEXT", required: true });

    // depth 3 is rejected.
    expect(() =>
      validateFieldConfig("GROUP", {
        subFields: [
          {
            key: "l2",
            type: "GROUP",
            config: { subFields: [{ key: "l3", type: "GROUP", config: { subFields: [] } }] },
          },
        ],
      }),
    ).toThrow();
  });

  it("rejects invalid or duplicate sub-field keys", () => {
    expect(() =>
      validateFieldConfig("GROUP", { subFields: [{ key: "Bad Key", type: "TEXT" }] }),
    ).toThrow();
    expect(() =>
      validateFieldConfig("GROUP", {
        subFields: [
          { key: "dup", type: "TEXT" },
          { key: "dup", type: "TEXT" },
        ],
      }),
    ).toThrow();
  });

  it("returns null for types that take no config, keeps optional IMAGE/NUMBER extras", () => {
    expect(validateFieldConfig("TEXT", { options: [{ value: "x" }] })).toBeNull();
    expect(validateFieldConfig("IMAGE", null)).toBeNull();
    expect(validateFieldConfig("IMAGE", { accept: ["jpg"] })).toEqual({ accept: ["jpg"] });
    expect(validateFieldConfig("NUMBER", { min: 0, max: 5 })).toEqual({ min: 0, max: 5 });
  });
});
