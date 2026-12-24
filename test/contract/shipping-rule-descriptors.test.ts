import { describe, expect, it } from "vitest";
import { keyExists } from "../../src/i18n/message-catalog.js";
import { composeFirstParty } from "../helpers/composition.js";
import type {
  ShippingQuoteContext,
  ShippingRuleField,
  ShippingRuleHandler,
} from "../../src/services/shipping/rules/types.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();
const { listShippingRuleHandlers } = await import("../../src/services/shipping/rules/registry.js");
const { listShippingProviders } = await import("../../src/services/shipping/carriers/registry.js");

/**
 * The shipping rules describe themselves (#94): the admin form is built from
 * `fields`, so the declaration is held to the code it describes, for EVERY rule
 * the core ships.
 *
 *  (a) a config made of the required fields alone (and one of `atLeastOneOf`)
 *      passes `validate`;
 *  (b) dropping a required field, or all of `atLeastOneOf`, makes it refuse, and
 *      a value below a declared `minimum` is refused;
 *  (c) every key of the config that `validate` and the rule's own function READ
 *      is declared, and every declared key is read.
 *
 * (c) knows what a handler reads because it hands the handler a config wrapped
 * in a Proxy (and every object or array inside it, so the keys of a tier are
 * seen too) and records each property it asks for. It is as good as the inputs
 * that reach each branch: the configs tried are the empty one, the full one and
 * each declared field alone, against a basket with a fragile, heavy, boxed line.
 * A key read through `Object.keys(config)` or a spread would not be seen.
 */

const handlers = listShippingRuleHandlers();

const sample = (field: ShippingRuleField): unknown => {
  if (field.key === "currency") return "EUR";
  switch (field.type) {
    case "integer":
      return Math.max(5, field.minimum ?? 0);
    case "string":
      return "x";
    case "string_list":
      return ["x"];
    case "boolean":
      return true;
    case "list":
      return [Object.fromEntries((field.fields ?? []).map((f) => [f.key, sample(f)]))];
  }
};

const required = (fields: readonly ShippingRuleField[]) => fields.filter((f) => f.required);
const configOf = (fields: readonly ShippingRuleField[]) =>
  Object.fromEntries(fields.map((f) => [f.key, sample(f)]));

function requiredConfig(rule: ShippingRuleHandler): Record<string, unknown> {
  const fields = rule.fields ?? [];
  const config: Record<string, unknown> = {};
  for (const field of required(fields)) {
    config[field.key] =
      field.type === "list" ? [configOf(required(field.fields ?? []))] : sample(field);
  }
  const one = rule.atLeastOneOf?.[0];
  if (one) config[one] = sample(fields.find((f) => f.key === one)!);
  return config;
}

const ctx: ShippingQuoteContext = {
  currency: {
    code: "EUR",
    minorUnit: 2,
    symbol: "€",
    symbolPosition: "BEFORE",
    roundingMode: "HALF_UP",
    decimalSeparator: null,
    thousandSeparator: null,
  },
  destination: { countryCode: "DE", regionCode: "BE", postcode: "10115" },
  lines: [
    {
      productId: "p",
      quantity: 2,
      unitPriceMinor: 1000,
      weightGrams: 1500,
      lengthMm: 300,
      widthMm: 200,
      heightMm: 100,
      fragile: true,
      collectionIds: ["x"],
      kind: "PHYSICAL",
    },
  ],
  subtotalMinor: 2000,
  customerGroupKey: "x",
  convert: (amountMinor) => ({ amountMinor, approximate: false }),
  carrierQuote: { amountMinor: 700, currency: "EUR" },
};

/** Wraps a config so that every key a handler asks for is recorded, with its path. */
function watched(config: Record<string, unknown>, seen: Set<string>): Record<string, unknown> {
  const wrap = (value: unknown, path: string): unknown => {
    if (typeof value !== "object" || value === null) return value;
    const isArray = Array.isArray(value);
    return new Proxy(value as object, {
      get(target, prop, receiver) {
        const raw = Reflect.get(target, prop, receiver);
        if (typeof prop === "string" && !(isArray && (prop === "length" || /^\d+$/.test(prop)))) {
          if (!(isArray && prop in Array.prototype)) {
            seen.add(path ? `${path}.${prop}` : prop);
            return wrap(raw, path ? `${path}.${prop}` : prop);
          }
        }
        // An item of a list keeps the path of the list.
        return isArray && typeof prop === "string" && /^\d+$/.test(prop) ? wrap(raw, path) : raw;
      },
    });
  };
  return wrap(config, "") as Record<string, unknown>;
}

const paths = (fields: readonly ShippingRuleField[], at = ""): string[] =>
  fields.flatMap((f) => {
    const path = at ? `${at}.${f.key}` : f.key;
    return [path, ...(f.fields ? paths(f.fields, path) : [])];
  });

function read(rule: ShippingRuleHandler): Set<string> {
  const seen = new Set<string>();
  const fields = rule.fields ?? [];
  const tried = [
    {},
    configOf(fields),
    ...fields.map((f) => configOf([f])),
    ...fields.map((f) => ({ ...configOf(fields), [f.key]: undefined })),
  ];
  for (const config of tried) {
    rule.validate?.(watched(config, seen));
    if (rule.kind === "gate") rule.evaluate!(watched(config, seen), ctx);
    else rule.rate!(watched(config, seen), ctx, 100);
  }
  return seen;
}

describe("shipping rule descriptors — every shipped rule declares what it reads (#94)", () => {
  it("lists the rules the core ships, each with fields", () => {
    expect(handlers.length).toBeGreaterThanOrEqual(20);
    for (const rule of handlers) {
      expect(rule.fields, `rule "${rule.type}" declares no fields`).toBeDefined();
    }
  });

  describe.each(handlers.map((rule) => [rule.type, rule] as const))("%s", (type, rule) => {
    const fields = rule.fields ?? [];

    it("(a) is accepted with its required fields alone, and one of atLeastOneOf", () => {
      expect(
        rule.validate?.(requiredConfig(rule)),
        `rule "${type}": its required fields alone`,
      ).toBeNull();
    });

    it("(b) is refused without each required field, and without any of atLeastOneOf", () => {
      for (const field of required(fields)) {
        const config = requiredConfig(rule);
        delete config[field.key];
        expect(
          rule.validate?.(config),
          `rule "${type}": field "${field.key}" is declared required, but validate accepts a config without it`,
        ).not.toBeNull();
        for (const item of required(field.fields ?? [])) {
          const [tier] = requiredConfig(rule)[field.key] as Record<string, unknown>[];
          delete tier![item.key];
          expect(
            rule.validate?.({ ...requiredConfig(rule), [field.key]: [tier] }),
            `rule "${type}": field "${field.key}.${item.key}" is declared required, but validate accepts an item without it`,
          ).not.toBeNull();
        }
      }
      if (rule.atLeastOneOf?.length) {
        const config = requiredConfig(rule);
        for (const key of rule.atLeastOneOf) delete config[key];
        expect(
          rule.validate?.(config),
          `rule "${type}": atLeastOneOf ${JSON.stringify(rule.atLeastOneOf)} is declared, but validate accepts a config with none`,
        ).not.toBeNull();
      } else {
        // A rule that declares no atLeastOneOf has no optional-but-needed pair.
        expect(rule.atLeastOneOf ?? []).toEqual([]);
      }
    });

    it("says what each text is a key of, and which end of a band a number is (#222)", () => {
      const all = [fields, ...fields.map((f) => f.fields ?? [])].flat();
      for (const f of all.filter((f) => f.type === "string" || f.type === "string_list")) {
        expect(f.source, `rule "${type}": "${f.key}" names no source of its values`).toBeDefined();
      }
      for (const f of all.filter((f) => f.list)) expect(f.source).toBe(f.list);
      // A key named as an end is declared as one, so a form never reads the name.
      for (const f of all.filter((f) => /^(min|max|upTo)/.test(f.key) && f.type === "integer")) {
        expect(f.bound, `rule "${type}": "${f.key}" does not say which end it is`).toBe(
          f.key.startsWith("upTo") ? "up_to" : f.key.slice(0, 3),
        );
      }
    });

    it("says where the currency of every amount is (#172)", () => {
      const amounts = [fields, ...fields.map((f) => f.fields ?? [])].flatMap((siblings) =>
        siblings
          .filter((f) => f.unit === "minor" || f.unit === "minor_per_kg")
          .map((f) => ({ f, siblings })),
      );
      for (const { f, siblings } of amounts) {
        expect(
          siblings.map((s) => s.key),
          `rule "${type}": amount "${f.key}" names no currency key beside it`,
        ).toContain(f.currencyKey);
      }
    });

    it("(b) refuses a value below a declared minimum", () => {
      for (const field of fields.filter((f) => f.minimum !== undefined)) {
        const config = { ...requiredConfig(rule), [field.key]: field.minimum! - 1 };
        expect(
          rule.validate?.(config),
          `rule "${type}": field "${field.key}" declares minimum ${field.minimum}, but validate accepts ${field.minimum! - 1}`,
        ).not.toBeNull();
      }
    });

    it("(c) declares every config key it reads, and reads every key it declares", () => {
      const seen = read(rule);
      const declared = new Set(paths(fields));
      for (const key of seen) {
        expect(
          declared.has(key),
          `rule "${type}" reads config key "${key}", which its fields do not declare`,
        ).toBe(true);
      }
      for (const key of declared) {
        expect(
          seen.has(key),
          `rule "${type}" declares config key "${key}", which nothing in it reads`,
        ).toBe(true);
      }
    });

    it("names itself and every field in both languages", () => {
      const keys = [
        `shipping.rule_type.${type}`,
        ...paths(fields).map((p) => `shipping.rule_field.${type}.${p}`),
      ];
      for (const key of keys) {
        for (const locale of ["en", "fa"]) {
          expect(keyExists(key, locale), `"${key}" is missing from the ${locale} catalogue`).toBe(
            true,
          );
        }
      }
      const labelKeys = fields.flatMap(function labels(f): string[] {
        return [f.labelKey, ...(f.fields ?? []).flatMap(labels)];
      });
      expect(labelKeys.sort()).toEqual(
        paths(fields)
          .map((p) => `shipping.rule_field.${type}.${p}`)
          .sort(),
      );
    });
  });

  it("a rule cannot be defined with a list inside a list, or a one-of that names no field", async () => {
    const { defineShippingRule } = await import("../../src/services/shipping/rules/define.js");
    const base = { type: "x", kind: "gate" as const, evaluate: () => ({ ok: true }) };
    const field = (over: Partial<ShippingRuleField>): ShippingRuleField => ({
      key: "a",
      labelKey: "k",
      type: "integer",
      required: false,
      ...over,
    });
    expect(() =>
      defineShippingRule({
        ...base,
        fields: [field({ type: "list", fields: [field({ type: "list", fields: [field({})] })] })],
      }),
    ).toThrow(/may not hold a list/);
    expect(() =>
      defineShippingRule({ ...base, fields: [field({ unit: "minor", currencyKey: "money" })] }),
    ).toThrow(/in "money", which is not a field beside it/);
    expect(() => defineShippingRule({ ...base, fields: [field({})], atLeastOneOf: ["b"] })).toThrow(
      /"b", which is not one of its fields/,
    );
  });

  it("every provider the core ships names itself and says what it needs", () => {
    for (const provider of listShippingProviders()) {
      const labelKey = provider.labelKey ?? `shipping.provider.${provider.key}`;
      expect(
        provider.credentialFields,
        `provider "${provider.key}" declares no credentialFields`,
      ).toBeDefined();
      for (const key of [labelKey, ...(provider.credentialFields ?? []).map((f) => f.labelKey)]) {
        for (const locale of ["en", "fa"]) {
          expect(keyExists(key, locale), `"${key}" is missing from the ${locale} catalogue`).toBe(
            true,
          );
        }
      }
    }
  });
});
