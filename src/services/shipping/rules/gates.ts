import { defineShippingRule } from "./define.js";
import { ruleFields } from "./fields.js";
import { readInt, readString, readStringArray } from "./config.js";
import { inOrderCurrency, notConvertible } from "./money.js";
import { oneOfInConfig, requiredInConfig } from "./types.js";
import type { ShippingLine, ShippingQuoteContext, ShippingRuleHandler } from "./types.js";

/**
 * Shipping GATE rules (M29 T29.21) — do we offer this method to this basket
 * and this destination at all. Any failing gate makes the method unavailable
 * with a reason; €0 is never the answer to "can't ship this".
 */

function totalWeight(ctx: ShippingQuoteContext): number {
  return ctx.lines.reduce((g, l) => g + l.weightGrams * l.quantity, 0);
}
function itemCount(ctx: ShippingQuoteContext): number {
  return ctx.lines.reduce((n, l) => n + l.quantity, 0);
}
function maxDimension(line: ShippingLine): number {
  return Math.max(line.lengthMm, line.widthMm, line.heightMm);
}

/** The gates this file defines, each held to its kind as it is listed (M72 T72.4). */
const handlers: ShippingRuleHandler[] = [];
function shippingRule(handler: ShippingRuleHandler): void {
  handlers.push(defineShippingRule(handler));
}

// A destination gate on the METHOD, independent of the zone: a courier that
// only serves certain countries/regions regardless of how zones are drawn.
shippingRule({
  type: "destination",
  kind: "gate",
  fields: ruleFields("destination", [
    { key: "countries", type: "string_list", source: "countries" },
    { key: "regions", type: "string_list", source: "regions" },
  ]),
  atLeastOneOf: ["countries", "regions"],
  validate: (c) =>
    readStringArray(c, "countries") || readStringArray(c, "regions")
      ? null
      : oneOfInConfig("countries", "regions"),
  evaluate: (config, ctx) => {
    const countries = readStringArray(config, "countries")?.map((s) => s.toUpperCase());
    const regions = readStringArray(config, "regions")?.map((s) => s.toUpperCase());
    const country = ctx.destination.countryCode.toUpperCase();
    const region = ctx.destination.regionCode?.toUpperCase() ?? null;
    const okCountry = !countries || countries.includes(country);
    const okRegion = !regions || (region !== null && regions.includes(region));
    // Both configured ⇒ both must pass; only one configured ⇒ only that one.
    return okCountry && okRegion
      ? { ok: true }
      : { ok: false, reasonKey: "shipping.gate_destination" };
  },
});

shippingRule({
  type: "weight_range",
  kind: "gate",
  fields: ruleFields("weight_range", [
    { key: "minGrams", type: "integer", unit: "grams", bound: "min" },
    { key: "maxGrams", type: "integer", unit: "grams", bound: "max" },
  ]),
  atLeastOneOf: ["minGrams", "maxGrams"],
  validate: (c) =>
    readInt(c, "minGrams") == null && readInt(c, "maxGrams") == null
      ? oneOfInConfig("minGrams", "maxGrams")
      : null,
  evaluate: (config, ctx) => {
    const grams = totalWeight(ctx);
    const min = readInt(config, "minGrams");
    const max = readInt(config, "maxGrams");
    if (min != null && grams < min) return { ok: false, reasonKey: "shipping.gate_weight_min" };
    if (max != null && grams > max) return { ok: false, reasonKey: "shipping.gate_weight_max" };
    return { ok: true };
  },
});

shippingRule({
  type: "dimension_limit",
  kind: "gate",
  fields: ruleFields("dimension_limit", [
    { key: "maxMm", type: "integer", unit: "mm", required: true, bound: "max" },
  ]),
  validate: (c) => (readInt(c, "maxMm") == null ? requiredInConfig("maxMm") : null),
  evaluate: (config, ctx) => {
    const max = readInt(config, "maxMm") ?? Infinity;
    const oversize = ctx.lines.some((l) => maxDimension(l) > max);
    return oversize ? { ok: false, reasonKey: "shipping.gate_dimension" } : { ok: true };
  },
});

shippingRule({
  type: "order_value_range",
  kind: "gate",
  fields: ruleFields("order_value_range", [
    { key: "minMinor", type: "integer", unit: "minor", currencyKey: "currency", bound: "min" },
    { key: "maxMinor", type: "integer", unit: "minor", currencyKey: "currency", bound: "max" },
    // The bounds' currency (#172); left out, they are in the order's.
    { key: "currency", type: "string", source: "currencies" },
  ]),
  atLeastOneOf: ["minMinor", "maxMinor"],
  validate: (c) =>
    readInt(c, "minMinor") == null && readInt(c, "maxMinor") == null
      ? oneOfInConfig("minMinor", "maxMinor")
      : null,
  evaluate: (config, ctx) => {
    const min = readInt(config, "minMinor");
    const max = readInt(config, "maxMinor");
    const currency = readString(config, "currency");
    if (min != null) {
      const bound = inOrderCurrency(ctx, min, currency);
      if ("unconvertible" in bound) return { ok: false, ...notConvertible(bound.from) };
      if (ctx.subtotalMinor < bound.amountMinor)
        return { ok: false, reasonKey: "shipping.gate_value_min" };
    }
    if (max != null) {
      const bound = inOrderCurrency(ctx, max, currency);
      if ("unconvertible" in bound) return { ok: false, ...notConvertible(bound.from) };
      if (ctx.subtotalMinor > bound.amountMinor)
        return { ok: false, reasonKey: "shipping.gate_value_max" };
    }
    return { ok: true };
  },
});

shippingRule({
  type: "item_count",
  kind: "gate",
  fields: ruleFields("item_count", [
    { key: "min", type: "integer", unit: "items", bound: "min" },
    { key: "max", type: "integer", unit: "items", bound: "max" },
  ]),
  atLeastOneOf: ["min", "max"],
  validate: (c) =>
    readInt(c, "min") == null && readInt(c, "max") == null ? oneOfInConfig("min", "max") : null,
  evaluate: (config, ctx) => {
    const count = itemCount(ctx);
    const min = readInt(config, "min");
    const max = readInt(config, "max");
    if (min != null && count < min) return { ok: false, reasonKey: "shipping.gate_items_min" };
    if (max != null && count > max) return { ok: false, reasonKey: "shipping.gate_items_max" };
    return { ok: true };
  },
});

shippingRule({
  type: "category_allow",
  kind: "gate",
  fields: ruleFields("category_allow", [
    { key: "collections", type: "string_list", required: true, list: "entries", source: "entries" },
  ]),
  validate: (c) => (readStringArray(c, "collections") ? null : requiredInConfig("collections")),
  evaluate: (config, ctx) => {
    const allow = readStringArray(config, "collections") ?? [];
    const everyLineAllowed = ctx.lines.every((l) => l.collectionIds.some((c) => allow.includes(c)));
    return everyLineAllowed ? { ok: true } : { ok: false, reasonKey: "shipping.gate_category" };
  },
});

shippingRule({
  type: "category_deny",
  kind: "gate",
  fields: ruleFields("category_deny", [
    { key: "collections", type: "string_list", required: true, list: "entries", source: "entries" },
  ]),
  validate: (c) => (readStringArray(c, "collections") ? null : requiredInConfig("collections")),
  evaluate: (config, ctx) => {
    const deny = readStringArray(config, "collections") ?? [];
    const anyDenied = ctx.lines.some((l) => l.collectionIds.some((c) => deny.includes(c)));
    return anyDenied ? { ok: false, reasonKey: "shipping.gate_category" } : { ok: true };
  },
});

shippingRule({
  type: "product_kind",
  kind: "gate",
  fields: ruleFields("product_kind", [
    {
      key: "kinds",
      type: "string_list",
      required: true,
      list: "productKinds",
      source: "productKinds",
    },
  ]),
  validate: (c) => (readStringArray(c, "kinds") ? null : requiredInConfig("kinds")),
  evaluate: (config, ctx) => {
    const kinds = readStringArray(config, "kinds")?.map((s) => s.toUpperCase()) ?? [];
    const everyLineOk = ctx.lines.every((l) => kinds.includes(l.kind.toUpperCase()));
    return everyLineOk ? { ok: true } : { ok: false, reasonKey: "shipping.gate_product_kind" };
  },
});

shippingRule({
  type: "customer_group",
  kind: "gate",
  fields: ruleFields("customer_group", [
    { key: "groups", type: "string_list", required: true, source: "customerGroups" },
  ]),
  validate: (c) => (readStringArray(c, "groups") ? null : requiredInConfig("groups")),
  evaluate: (config, ctx) => {
    const groups = readStringArray(config, "groups") ?? [];
    return ctx.customerGroupKey && groups.includes(ctx.customerGroupKey)
      ? { ok: true }
      : { ok: false, reasonKey: "shipping.gate_customer_group" };
  },
});

/** The gates the core ships, in the order they are defined: commerce contributes them. */
export const shippingGates: readonly ShippingRuleHandler[] = handlers;
