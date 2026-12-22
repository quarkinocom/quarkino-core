import { describe, expect, it, vi } from "vitest";

/**
 * M29 T29.2 — the sale-rule registry's contract. Two themes run through every
 * case: a mistake in a panel definition must fail at BOOT (not at request time),
 * and a rule that is hidden must also be **unwritable** — hiding is never the
 * only enforcement.
 *
 * The registry is pure: importing the database here throws, so any accidental
 * I/O dependency in the registry graph fails this file immediately (AC10).
 */
vi.mock("../../../database/prisma.js", () => {
  throw new Error("the sale-rule registry must not import the database");
});

const { defineSalePanel } = await import("./define.js");
const {
  buildSaleRegistryForTests,
  defaultSaleValues,
  describeSalePanels,
  dependencySatisfied,
  visibleSalePanels,
} = await import("./registry.js");
const { validateSaleValues } = await import("./validate.js");

// The features the fixture's panels may name: in the app they are the units'
// composed with the panels, checked where the panels are composed (D76.4).
const featureExists = (key: string) => key === "coupons";
const { checkFieldValue } = await import("./field-value.js");
const { enSaleRules } = await import("../../../modules/commerce/messages/en/sale-rules.js");
const { faSaleRules } = await import("../../../modules/commerce/messages/fa/sale-rules.js");

/** A representative three-panel fixture: money, a gated module, a dependency. */
function panelsFixture() {
  const tax = defineSalePanel({
    key: "tax",
    titleKey: "sale_rules.tax.title",
    group: "money",
    sortOrder: 1,
    fields: [
      { key: "tax_enabled", type: "boolean", labelKey: "sale_rules.tax.enabled" },
      {
        key: "tax_percent",
        type: "percent",
        labelKey: "sale_rules.tax.percent",
        dependsOn: { field: "tax_enabled", equals: true },
      },
      {
        key: "tax_behavior",
        type: "select",
        labelKey: "sale_rules.tax.behavior",
        options: [{ value: "INCLUSIVE" }, { value: "EXCLUSIVE" }, { value: "NONE" }],
      },
      { key: "tax_note", type: "alert", labelKey: "sale_rules.tax.note" },
    ],
    defaults: { tax_enabled: false, tax_percent: 0, tax_behavior: "INCLUSIVE" },
    normalize: (values) =>
      values.tax_enabled === false ? { ...values, tax_percent: 0 } : { ...values },
  });

  const coupons = defineSalePanel({
    key: "coupons",
    titleKey: "sale_rules.coupons.title",
    group: "money",
    sortOrder: 2,
    featureKey: "coupons", // disappears with the coupons module
    requiredCapability: "coupons:manage",
    fields: [
      { key: "coupons_active", type: "boolean", labelKey: "sale_rules.coupons.active" },
      {
        key: "coupons_max",
        type: "number",
        labelKey: "sale_rules.coupons.max",
        min: 0,
        max: 10,
        integer: true,
      },
    ],
    defaults: { coupons_active: true, coupons_max: 1 },
  });

  const shipping = defineSalePanel({
    key: "shipping",
    titleKey: "sale_rules.shipping.title",
    group: "fulfillment",
    requiredCapability: "shipping:manage",
    fields: [
      {
        key: "shipping_methods",
        type: "shipping_method_ref",
        labelKey: "sale_rules.shipping.methods",
        multiple: true,
        maxItems: 3,
      },
      { key: "shipping_secret", type: "text", labelKey: "sale_rules.shipping.secret" },
    ],
    defaults: { shipping_methods: [], shipping_secret: "" },
    redact: (ctx) => (ctx.hasCapability?.("settings:manage") ? [] : ["shipping_secret"]),
  });

  return [tax, coupons, shipping];
}

const panels = panelsFixture();
const allOn = {
  featureEnabled: () => true,
  hasCapability: () => true,
};

function expectFieldErrors(fn: () => unknown, expected: Record<string, string>) {
  try {
    fn();
  } catch (err) {
    const e = err as { statusCode?: number; details?: { fields?: Record<string, string> } };
    expect(e.statusCode).toBe(422);
    expect(e.details?.fields).toEqual(expected);
    return;
  }
  throw new Error("Expected a validation error");
}

describe("sale-rule registry guards (boot-time)", () => {
  it("rejects a duplicate panel key", () => {
    const panel = defineSalePanel({
      key: "tax",
      titleKey: "t",
      group: "money",
      fields: [],
      defaults: {},
    });
    expect(() => buildSaleRegistryForTests([panel, { ...panel }], featureExists)).toThrow(
      /Duplicate sale panel key registered: "tax"/,
    );
  });

  it("rejects a field key claimed by two panels, naming both", () => {
    const a = defineSalePanel({
      key: "alpha",
      titleKey: "t",
      group: "money",
      fields: [{ key: "shared_key", type: "boolean", labelKey: "l" }],
      defaults: { shared_key: false },
    });
    const b = defineSalePanel({
      key: "beta",
      titleKey: "t",
      group: "money",
      fields: [{ key: "shared_key", type: "boolean", labelKey: "l" }],
      defaults: { shared_key: true },
    });
    expect(() => buildSaleRegistryForTests([a, b], featureExists)).toThrow(
      /Duplicate sale field key "shared_key" registered by panels "alpha" and "beta"/,
    );
  });

  it("rejects an unknown feature or capability", () => {
    const badFeature = defineSalePanel({
      key: "gamma",
      titleKey: "t",
      group: "money",
      featureKey: "nope",
      fields: [],
      defaults: {},
    });
    expect(() => buildSaleRegistryForTests([badFeature], featureExists)).toThrow(
      /unknown feature: "nope"/,
    );

    const badCapability = defineSalePanel({
      key: "delta",
      titleKey: "t",
      group: "money",
      requiredCapability: "money:print" as never,
      fields: [],
      defaults: {},
    });
    expect(() => buildSaleRegistryForTests([badCapability], featureExists)).toThrow(
      /unknown capability: "money:print"/,
    );
  });

  it("rejects a writable field with a missing or ill-typed default", () => {
    const missing = defineSalePanel({
      key: "epsilon",
      titleKey: "t",
      group: "money",
      fields: [{ key: "some_flag", type: "boolean", labelKey: "l" }],
      defaults: {},
    });
    expect(() => buildSaleRegistryForTests([missing], featureExists)).toThrow(/has no default/);

    const wrongType = defineSalePanel({
      key: "zeta",
      titleKey: "t",
      group: "money",
      fields: [{ key: "some_count", type: "number", labelKey: "l", min: 0, max: 5 }],
      defaults: { some_count: 99 },
    });
    expect(() => buildSaleRegistryForTests([wrongType], featureExists)).toThrow(
      /has an invalid default/,
    );
  });

  it("rejects a dependency on a field that does not exist", () => {
    const panel = defineSalePanel({
      key: "eta",
      titleKey: "t",
      group: "money",
      fields: [
        {
          key: "child_value",
          type: "boolean",
          labelKey: "l",
          dependsOn: { field: "ghost_field", equals: true },
        },
      ],
      defaults: { child_value: false },
    });
    expect(() => buildSaleRegistryForTests([panel], featureExists)).toThrow(
      /depends on an unknown field: "ghost_field"/,
    );
  });

  it("rejects malformed keys", () => {
    const panel = defineSalePanel({
      key: "Bad-Key",
      titleKey: "t",
      group: "money",
      fields: [],
      defaults: {},
    });
    expect(() => buildSaleRegistryForTests([panel], featureExists)).toThrow(
      /Invalid sale panel key/,
    );
  });

  it("accepts the fixture and indexes its fields", () => {
    const registry = buildSaleRegistryForTests(panels, featureExists);
    expect(registry.panels).toHaveLength(3);
    expect(registry.fieldOwner.get("coupons_max")?.key).toBe("coupons");
    expect(registry.fields.get("tax_percent")?.type).toBe("percent");
  });
});

describe("descriptor", () => {
  it("returns every visible panel in a deterministic order", () => {
    const described = describeSalePanels(allOn, panels);
    expect(described.map((p) => p.key)).toEqual(["shipping", "tax", "coupons"]);
    // Same input, same output — the admin form never reshuffles between reads.
    expect(describeSalePanels(allOn, panels)).toEqual(described);
  });

  it("omits a panel whose feature is off", () => {
    const ctx = { featureEnabled: (k: string) => k !== "coupons", hasCapability: () => true };
    expect(describeSalePanels(ctx, panels).map((p) => p.key)).toEqual(["shipping", "tax"]);
  });

  it("omits a panel the reader lacks the capability for (default-deny)", () => {
    const ctx = {
      featureEnabled: () => true,
      hasCapability: (c: string) => c === "settings:manage",
    };
    expect(describeSalePanels(ctx, panels).map((p) => p.key)).toEqual(["tax"]);
  });

  it("marks a dependency-gated field disabled without hiding it", () => {
    const off = describeSalePanels({ ...allOn, values: { tax_enabled: false } }, panels);
    const percent = off.find((p) => p.key === "tax")?.fields.find((f) => f.key === "tax_percent");
    expect(percent?.disabled).toBe(true);
    expect(percent?.dependsOn).toEqual({ field: "tax_enabled", equals: true });

    const on = describeSalePanels({ ...allOn, values: { tax_enabled: true } }, panels);
    expect(
      on.find((p) => p.key === "tax")?.fields.find((f) => f.key === "tax_percent")?.disabled,
    ).toBe(false);
  });

  it("withholds a redacted field from a reader that may not see it", () => {
    const limited = {
      featureEnabled: () => true,
      hasCapability: (c: string) => c === "shipping:manage",
    };
    const shipping = describeSalePanels(limited, panels).find((p) => p.key === "shipping");
    expect(shipping?.fields.map((f) => f.key)).toEqual(["shipping_methods"]);
    expect(JSON.stringify(shipping)).not.toContain("shipping_secret");

    const privileged = describeSalePanels(allOn, panels).find((p) => p.key === "shipping");
    expect(privileged?.fields.map((f) => f.key)).toEqual(["shipping_methods", "shipping_secret"]);
  });

  it("translates titles and labels through the injected resolver", () => {
    const ctx = { ...allOn, translate: (k: string) => `fa:${k}` };
    const tax = describeSalePanels(ctx, panels).find((p) => p.key === "tax");
    expect(tax?.title).toBe("fa:sale_rules.tax.title");
    expect(tax?.titleKey).toBe("sale_rules.tax.title");
    expect(tax?.fields[0]?.label).toBe("fa:sale_rules.tax.enabled");
  });

  it("carries the constraints the client needs to render the field", () => {
    const tax = describeSalePanels(allOn, panels).find((p) => p.key === "tax");
    const percent = tax?.fields.find((f) => f.key === "tax_percent");
    expect(percent).toMatchObject({ type: "percent", min: 0, max: 100 });
    const behavior = tax?.fields.find((f) => f.key === "tax_behavior");
    expect(behavior?.options?.map((o) => o.value)).toEqual(["INCLUSIVE", "EXCLUSIVE", "NONE"]);
  });

  it("resolves a ref field's options from the injected port", () => {
    const ctx = {
      ...allOn,
      options: { shippingMethods: [{ value: "m1", label: "DHL" }] },
    };
    const shipping = describeSalePanels(ctx, panels).find((p) => p.key === "shipping");
    expect(shipping?.fields[0]?.options).toEqual([{ value: "m1", label: "DHL" }]);
  });

  it("merges every panel's defaults into the value floor", () => {
    expect(defaultSaleValues(panels)).toEqual({
      tax_enabled: false,
      tax_percent: 0,
      tax_behavior: "INCLUSIVE",
      coupons_active: true,
      coupons_max: 1,
      shipping_methods: [],
      shipping_secret: "",
    });
  });

  it("lists visible panels for a context", () => {
    expect(visibleSalePanels(allOn, panels).map((p) => p.key)).toEqual([
      "shipping",
      "tax",
      "coupons",
    ]);
  });
});

describe("validation", () => {
  const ctx = allOn;

  it("accepts a valid patch and round-trips it when no normalizer applies", () => {
    const out = validateSaleValues({ values: { coupons_max: 3 }, ctx, panels });
    expect(out).toEqual({ coupons_max: 3 });
  });

  it("rejects a key no panel declares", () => {
    expectFieldErrors(() => validateSaleValues({ values: { nope: 1 }, ctx, panels }), {
      nope: "sale_rules.field_unknown",
    });
  });

  it("rejects a key whose feature is off, even though the panel is merely hidden", () => {
    const featureOff = {
      featureEnabled: (k: string) => k !== "coupons",
      hasCapability: () => true,
    };
    expectFieldErrors(
      () => validateSaleValues({ values: { coupons_max: 2 }, ctx: featureOff, panels }),
      { coupons_max: "sale_rules.panel_unavailable" },
    );
  });

  it("answers a capability failure with 403, not a field message", () => {
    const noCoupons = {
      featureEnabled: () => true,
      hasCapability: (c: string) => c !== "coupons:manage",
    };
    try {
      validateSaleValues({ values: { coupons_max: 2, tax_enabled: true }, ctx: noCoupons, panels });
      throw new Error("Expected a forbidden error");
    } catch (err) {
      const e = err as { statusCode?: number; messageKey?: string };
      expect(e.statusCode).toBe(403);
      expect(e.messageKey).toBe("sale_rules.panel_forbidden");
    }
  });

  it("🔴 F-357: a field withheld from a reader cannot be written by that reader", () => {
    const limited = {
      featureEnabled: () => true,
      hasCapability: (c: string) => c === "shipping:manage",
    };
    try {
      validateSaleValues({ values: { shipping_secret: "x" }, ctx: limited, panels });
      throw new Error("a redacted field was accepted for writing");
    } catch (err) {
      const e = err as { statusCode?: number; messageKey?: string; messageParams?: unknown };
      expect(e.statusCode).toBe(403);
      expect(e.messageKey).toBe("sale_rules.panel_forbidden");
      expect(JSON.stringify(e.messageParams)).toContain("shipping_secret");
    }
    // The reader who may see it may write it.
    expect(validateSaleValues({ values: { shipping_secret: "x" }, ctx: allOn, panels })).toEqual({
      shipping_secret: "x",
    });
  });

  it("rejects a value outside its range and reports the field by key", () => {
    expectFieldErrors(() => validateSaleValues({ values: { coupons_max: 11 }, ctx, panels }), {
      coupons_max: "sale_rules.field_out_of_range",
    });
    expectFieldErrors(() => validateSaleValues({ values: { coupons_max: 1.5 }, ctx, panels }), {
      coupons_max: "sale_rules.field_not_integer",
    });
    expectFieldErrors(
      () => validateSaleValues({ values: { coupons_active: "yes" }, ctx, panels }),
      {
        coupons_active: "sale_rules.field_invalid_type",
      },
    );
  });

  it("reports every offending field at once, and persists none of them", () => {
    expectFieldErrors(
      () =>
        validateSaleValues({
          values: { coupons_max: 11, coupons_active: 3, ghost: 1 },
          ctx,
          panels,
        }),
      {
        coupons_max: "sale_rules.field_out_of_range",
        coupons_active: "sale_rules.field_invalid_type",
        ghost: "sale_rules.field_unknown",
      },
    );
  });

  it("refuses a value for a field whose dependency is unmet", () => {
    expectFieldErrors(
      () =>
        validateSaleValues({
          values: { tax_percent: 22 },
          current: { tax_enabled: false },
          ctx,
          panels,
        }),
      { tax_percent: "sale_rules.field_unavailable" },
    );
  });

  it("allows enabling the controlling field and its dependent in one write", () => {
    const out = validateSaleValues({
      values: { tax_enabled: true, tax_percent: 22 },
      current: { tax_enabled: false },
      ctx,
      panels,
    });
    expect(out).toEqual({ tax_enabled: true, tax_percent: 22 });
  });

  it("refuses to write a display-only field", () => {
    expectFieldErrors(() => validateSaleValues({ values: { tax_note: "hi" }, ctx, panels }), {
      tax_note: "sale_rules.field_not_writable",
    });
  });

  it("validates select options and list fields", () => {
    expectFieldErrors(
      () => validateSaleValues({ values: { tax_behavior: "MAYBE" }, ctx, panels }),
      {
        tax_behavior: "sale_rules.field_invalid_option",
      },
    );
    const withMethods = {
      ...ctx,
      options: { shippingMethods: [{ value: "m1" }, { value: "m2" }] },
    };
    expect(
      validateSaleValues({ values: { shipping_methods: ["m1", "m2"] }, ctx: withMethods, panels }),
    ).toEqual({ shipping_methods: ["m1", "m2"] });
    expectFieldErrors(
      () =>
        validateSaleValues({
          values: { shipping_methods: ["m1", "ghost"] },
          ctx: withMethods,
          panels,
        }),
      { shipping_methods: "sale_rules.field_invalid_option" },
    );
    expectFieldErrors(
      () =>
        validateSaleValues({
          values: { shipping_methods: ["m1", "m1"] },
          ctx: withMethods,
          panels,
        }),
      { shipping_methods: "sale_rules.field_duplicate_item" },
    );
    expectFieldErrors(
      () =>
        validateSaleValues({
          values: { shipping_methods: ["m1", "m2", "m3", "m4"] },
          ctx: withMethods,
          panels,
        }),
      { shipping_methods: "sale_rules.field_too_many_items" },
    );
  });

  it("skips the membership check when the option source is unresolved", () => {
    // A caller that could not load the list must not have every value rejected.
    expect(validateSaleValues({ values: { shipping_methods: ["anything"] }, ctx, panels })).toEqual(
      { shipping_methods: ["anything"] },
    );
  });

  it("runs the owning panel's normalizer over its whole slice", () => {
    // Turning tax off clears the rate, even though the rate was not submitted.
    const out = validateSaleValues({
      values: { tax_enabled: false },
      current: { tax_enabled: true, tax_percent: 22 },
      ctx,
      panels,
    });
    expect(out).toEqual({ tax_enabled: false, tax_percent: 0 });
  });

  it("never lets a normalizer touch another panel's keys", () => {
    const out = validateSaleValues({
      values: { tax_enabled: false },
      current: { tax_enabled: true, tax_percent: 22, coupons_max: 5 },
      ctx,
      panels,
    });
    expect(out).not.toHaveProperty("coupons_max");
  });
});

describe("field checking", () => {
  it("treats null as clearing, unless the field is required", () => {
    expect(checkFieldValue({ key: "a", type: "text", labelKey: "l" }, null)).toBeNull();
    expect(checkFieldValue({ key: "a", type: "text", labelKey: "l", required: true }, null)).toBe(
      "sale_rules.field_required",
    );
    expect(checkFieldValue({ key: "a", type: "text", labelKey: "l", required: true }, "  ")).toBe(
      "sale_rules.field_required",
    );
  });

  it("enforces text length and format", () => {
    expect(checkFieldValue({ key: "a", type: "text", labelKey: "l", maxLength: 3 }, "abcd")).toBe(
      "sale_rules.field_too_long",
    );
    expect(
      checkFieldValue({ key: "a", type: "text", labelKey: "l", pattern: /^[A-Z]+$/ }, "abc"),
    ).toBe("sale_rules.field_invalid_format");
  });

  it("defaults percent to 0…100 and money to non-negative whole units", () => {
    expect(checkFieldValue({ key: "a", type: "percent", labelKey: "l" }, 101)).toBe(
      "sale_rules.field_out_of_range",
    );
    expect(checkFieldValue({ key: "a", type: "percent", labelKey: "l" }, 9.975)).toBeNull();
    expect(checkFieldValue({ key: "a", type: "money", labelKey: "l" }, -1)).toBe(
      "sale_rules.field_out_of_range",
    );
    expect(checkFieldValue({ key: "a", type: "money", labelKey: "l" }, 10.5)).toBe(
      "sale_rules.field_not_integer",
    );
    expect(checkFieldValue({ key: "a", type: "duration_hours", labelKey: "l" }, 48)).toBeNull();
  });

  it("evaluates dependencies against the effective values", () => {
    const field = {
      key: "a",
      type: "boolean" as const,
      labelKey: "l",
      dependsOn: { field: "b", equals: true },
    };
    expect(dependencySatisfied(field, { b: true })).toBe(true);
    expect(dependencySatisfied(field, { b: false })).toBe(false);
    expect(dependencySatisfied(field, undefined)).toBe(false);
    expect(dependencySatisfied({ key: "a", type: "boolean", labelKey: "l" }, undefined)).toBe(true);
  });
});

describe("catalogs", () => {
  it("keeps en and fa at key parity", () => {
    expect(Object.keys(faSaleRules).sort()).toEqual(Object.keys(enSaleRules).sort());
  });

  it("has a message for every reason the registry can return", () => {
    const reasons = [
      "sale_rules.field_unknown",
      "sale_rules.field_unavailable",
      "sale_rules.field_not_writable",
      "sale_rules.field_required",
      "sale_rules.field_invalid_type",
      "sale_rules.field_not_integer",
      "sale_rules.field_out_of_range",
      "sale_rules.field_too_long",
      "sale_rules.field_invalid_format",
      "sale_rules.field_invalid_option",
      "sale_rules.field_too_many_items",
      "sale_rules.field_duplicate_item",
      "sale_rules.panel_unavailable",
      "sale_rules.panel_forbidden",
    ];
    for (const key of reasons) expect(enSaleRules[key]).toBeTruthy();
  });
});
