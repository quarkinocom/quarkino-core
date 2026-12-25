import { defineShippingRule } from "./define.js";
import { ruleFields } from "./fields.js";
import { readInt, readString, readTiers, type Tier } from "./config.js";
import { inOrderCurrency, notConvertible } from "./money.js";
import { requiredInConfig } from "./types.js";
import type { RateResult, ShippingQuoteContext, ShippingRuleHandler } from "./types.js";

/**
 * Shipping RATE rules (M29 T29.21) — what the fee IS. Rate rules compose in the
 * order they are authored, each receiving the running fee from the ones before,
 * so `handling_fee` after `tiered_by_weight` adds on top. Every amount is an
 * integer in the ORDER currency; a rule authored in another currency converts
 * through the injected `ctx.convert` and marks the result approximate (AC7).
 * A threshold converts the same way and marks nothing: it chooses the fee and
 * is no part of it (#172).
 */

function convertedAmount(
  ctx: ShippingQuoteContext,
  amountMinor: number,
  currency: string | null,
): RateResult {
  const conversion = inOrderCurrency(ctx, amountMinor, currency);
  // No rate to convert with: the method cannot be priced, so it is unavailable
  // with the currency named — not quoted as a figure in a currency nobody told
  // the reader about, which is what this was (#1087).
  if ("unconvertible" in conversion) {
    return { amountMinor: 0, unavailable: notConvertible(conversion.from) };
  }
  return conversion.approximate
    ? { amountMinor: conversion.amountMinor, approximate: true, rateUsedAt: conversion.rateUsedAt }
    : { amountMinor: conversion.amountMinor };
}

/**
 * A converted result carried through a rule's own arithmetic (#1087): the amount
 * replaced, and everything it says about the conversion kept — whether it was
 * approximated, when its rate was observed, and that it could not be converted
 * at all. Six rules rebuilt the result by hand as `{ amountMinor, approximate }`,
 * which is how a new field on the conversion gets dropped on the way out.
 */
function withAmount(converted: RateResult, amountMinor: number): RateResult {
  return converted.unavailable ? converted : { ...converted, amountMinor };
}

function totalWeight(ctx: ShippingQuoteContext): number {
  return ctx.lines.reduce((g, l) => g + l.weightGrams * l.quantity, 0);
}

/**
 * The parcel's volume, in cubic centimetres (M67 T67.5, D67.4).
 *
 * 🔴 **How the lines combine into a parcel is a declared simplification, not an
 * oversight** (AC 7). This SUMS each line's box volume, quantity included. That
 * is not what a packer does — three boxes go into one carton with air around
 * them, and a real answer needs a bin-packing model, the carton catalogue, and
 * an orientation for every item.
 *
 * Summing volumes is chosen because it errs in the safe direction and is
 * explicable to an operator: it never under-states the parcel, so the rule
 * cannot under-bill, which is the failure this whole rule exists to prevent. A
 * shop that needs true cartonisation needs a packing model, and that is a
 * different feature rather than a better constant.
 *
 * A line with any dimension missing contributes ZERO volume rather than being
 * skipped or defaulted: `readShippingDims` already answers 0 for absent or
 * malformed data, and a zero-volume line simply cannot push the parcel over its
 * actual weight — which is the fallback AC 4 asks for, arriving by arithmetic
 * rather than by a special case.
 */
function totalVolumeCm3(ctx: ShippingQuoteContext): number {
  return ctx.lines.reduce((v, l) => {
    const cm3 = (l.lengthMm / 10) * (l.widthMm / 10) * (l.heightMm / 10);
    return v + cm3 * l.quantity;
  }, 0);
}

/** Whether anything in the basket must not be dropped. */
function hasFragileLine(ctx: ShippingQuoteContext): boolean {
  return ctx.lines.some((l) => l.fragile);
}
function itemCount(ctx: ShippingQuoteContext): number {
  return ctx.lines.reduce((n, l) => n + l.quantity, 0);
}

/**
 * The tier whose upper bound covers `value`; past every bound, the last one
 * (F-142). A list with no open top band used to charge nothing above it.
 */
function tierFor(tiers: Tier[], value: number): Tier | null {
  for (const tier of tiers) {
    if (tier.upTo === null || value <= tier.upTo) return tier;
  }
  return tiers.at(-1) ?? null;
}

/** The rates this file defines, each held to its kind as it is listed (M72 T72.4). */
const handlers: ShippingRuleHandler[] = [];
function shippingRule(handler: ShippingRuleHandler): void {
  handlers.push(defineShippingRule(handler));
}

// A fixed fee. `currency` optional; defaults to the order currency.
shippingRule({
  type: "flat",
  kind: "rate",
  fields: ruleFields("flat", [
    { key: "amountMinor", type: "integer", unit: "minor", required: true, currencyKey: "currency" },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => (readInt(c, "amountMinor") == null ? requiredInConfig("amountMinor") : null),
  rate: (config, ctx) => {
    const currency = typeof config.currency === "string" ? config.currency : null;
    return convertedAmount(ctx, readInt(config, "amountMinor") ?? 0, currency);
  },
});

shippingRule({
  type: "tiered_by_price",
  kind: "rate",
  fields: ruleFields("tiered_by_price", [
    {
      key: "tiers",
      type: "list",
      required: true,
      fields: [
        {
          key: "upToMinor",
          type: "integer",
          unit: "minor",
          currencyKey: "upToCurrency",
          bound: "up_to",
        },
        // The bound's currency (#172): `currency` is the fee's. Left out, the bound is in the order's.
        { key: "upToCurrency", type: "string", source: "currencies" },
        {
          key: "amountMinor",
          type: "integer",
          unit: "minor",
          required: true,
          currencyKey: "currency",
        },
        { key: "currency", type: "string", source: "currencies" },
      ],
    },
  ]),
  validate: (c) => (readTiers(c, "upToMinor") ? null : { key: "shipping.rule_tiers_required" }),
  rate: (config, ctx) => {
    const tiers: Tier[] = [];
    for (const tier of readTiers(config, "upToMinor", "upToCurrency") ?? []) {
      if (tier.upTo === null) {
        tiers.push(tier);
        continue;
      }
      const bound = inOrderCurrency(ctx, tier.upTo, tier.upToCurrency);
      if ("unconvertible" in bound) {
        return { amountMinor: 0, unavailable: notConvertible(bound.from) };
      }
      tiers.push({ ...tier, upTo: bound.amountMinor });
    }
    const tier = tierFor(tiers, ctx.subtotalMinor);
    return tier ? convertedAmount(ctx, tier.amountMinor, tier.currency) : { amountMinor: 0 };
  },
});

shippingRule({
  type: "tiered_by_weight",
  kind: "rate",
  fields: ruleFields("tiered_by_weight", [
    {
      key: "tiers",
      type: "list",
      required: true,
      fields: [
        { key: "upToGrams", type: "integer", unit: "grams", bound: "up_to" },
        {
          key: "amountMinor",
          type: "integer",
          unit: "minor",
          required: true,
          currencyKey: "currency",
        },
        { key: "currency", type: "string", source: "currencies" },
      ],
    },
  ]),
  validate: (c) => (readTiers(c, "upToGrams") ? null : { key: "shipping.rule_tiers_required" }),
  rate: (config, ctx) => {
    const tier = tierFor(readTiers(config, "upToGrams") ?? [], totalWeight(ctx));
    return tier ? convertedAmount(ctx, tier.amountMinor, tier.currency) : { amountMinor: 0 };
  },
});

// Base fee × item count (Quark's "ضرب کرایه پایه در تعداد آیتم‌ها").
shippingRule({
  type: "per_item",
  kind: "rate",
  fields: ruleFields("per_item", [
    { key: "amountMinor", type: "integer", unit: "minor", required: true, currencyKey: "currency" },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => (readInt(c, "amountMinor") == null ? requiredInConfig("amountMinor") : null),
  rate: (config, ctx) => {
    const currency = typeof config.currency === "string" ? config.currency : null;
    const per = convertedAmount(ctx, readInt(config, "amountMinor") ?? 0, currency);
    return withAmount(per, per.amountMinor * itemCount(ctx));
  },
});

// Fee per kilogram, rounded UP to the next whole kg so a 1.2kg parcel pays for 2.
shippingRule({
  type: "per_kg",
  kind: "rate",
  fields: ruleFields("per_kg", [
    { key: "amountMinor", type: "integer", unit: "minor", required: true, currencyKey: "currency" },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => (readInt(c, "amountMinor") == null ? requiredInConfig("amountMinor") : null),
  rate: (config, ctx) => {
    const currency = typeof config.currency === "string" ? config.currency : null;
    const per = convertedAmount(ctx, readInt(config, "amountMinor") ?? 0, currency);
    const kg = Math.ceil(totalWeight(ctx) / 1000);
    return withAmount(per, per.amountMinor * kg);
  },
});

// Zero the running fee once the basket reaches a threshold (free over €200).
shippingRule({
  type: "free_over_threshold",
  kind: "rate",
  buildsOnRunningFee: true,
  fields: ruleFields("free_over_threshold", [
    {
      key: "thresholdMinor",
      type: "integer",
      unit: "minor",
      required: true,
      currencyKey: "currency",
    },
    // The threshold's currency (#172); left out, it is in the order's.
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) =>
    readInt(c, "thresholdMinor") == null ? requiredInConfig("thresholdMinor") : null,
  rate: (config, ctx, base) => {
    const configured = readInt(config, "thresholdMinor");
    if (configured === null) return { amountMinor: base };
    const threshold = inOrderCurrency(ctx, configured, readString(config, "currency"));
    if ("unconvertible" in threshold) {
      return { amountMinor: 0, unavailable: notConvertible(threshold.from) };
    }
    // Before the codes' discount, or after it where the shop says so.
    const basis = ctx.thresholdSubtotalMinor ?? ctx.subtotalMinor;
    return { amountMinor: basis >= threshold.amountMinor ? 0 : base };
  },
});

// A flat surcharge added on top of whatever the running fee is.
shippingRule({
  type: "handling_fee",
  kind: "rate",
  buildsOnRunningFee: true,
  fields: ruleFields("handling_fee", [
    { key: "amountMinor", type: "integer", unit: "minor", required: true, currencyKey: "currency" },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => (readInt(c, "amountMinor") == null ? requiredInConfig("amountMinor") : null),
  rate: (config, ctx, base) => {
    const currency = typeof config.currency === "string" ? config.currency : null;
    const fee = convertedAmount(ctx, readInt(config, "amountMinor") ?? 0, currency);
    return withAmount(fee, base + fee.amountMinor);
  },
});

// A percentage of the subtotal, in basis points so no float touches money.
shippingRule({
  type: "percent_of_subtotal",
  kind: "rate",
  fields: ruleFields("percent_of_subtotal", [
    { key: "basisPoints", type: "integer", unit: "basis_points", required: true },
  ]),
  validate: (c) => (readInt(c, "basisPoints") == null ? requiredInConfig("basisPoints") : null),
  rate: (config, ctx) => {
    const bps = readInt(config, "basisPoints") ?? 0;
    return { amountMinor: Math.round((ctx.subtotalMinor * bps) / 10000) };
  },
});

// The carrier bridge (T29.23): the fee is whatever the carrier quoted, resolved
// upstream and injected as `ctx.carrierQuote` (the engine is pure/sync, a
// provider call is async). No live quote ⇒ the method is UNAVAILABLE with
// `carrier_unavailable`, never €0 and never a crash (AC2).
shippingRule({
  type: "provider_quote",
  kind: "rate",
  fields: ruleFields("provider_quote", [
    { key: "carrierKey", type: "string", required: true, source: "carriers" },
  ]),
  validate: (c) =>
    typeof c.carrierKey === "string" && c.carrierKey.length > 0
      ? null
      : requiredInConfig("carrierKey"),
  rate: (_config, ctx) => {
    const quote = ctx.carrierQuote;
    if (!quote) {
      return { amountMinor: 0, unavailable: { reasonKey: "shipping.carrier_unavailable" } };
    }
    return convertedAmount(ctx, quote.amountMinor, quote.currency);
  },
});

/**
 * Dimensional (volumetric) weight — the big light box (M67 T67.5, D67.4, #251).
 *
 * Carriers bill on `L×W×H ÷ divisor` when that exceeds the actual weight,
 * because a parcel's cost to them is the space it occupies as much as its mass.
 * A rate engine that bills only on actual weight **under-charges systematically
 * on bulky goods**, and does it silently: every quote looks reasonable and the
 * shop simply earns less on exactly the parcels it should earn more on.
 *
 * 🔴 The **divisor is configured per rule**, never a constant. It is carrier-
 * and unit-specific — 5000 and 6000 are both common for cm/kg, and an air
 * carrier's differs from a road carrier's — so a constant would be wrong for
 * somebody on day one, and wrong invisibly.
 *
 * 🔴 The billable weight is the **maximum** of the two. Getting that backwards
 * — taking the minimum, or simply replacing actual with volumetric — under-bills
 * exactly the parcels the rule exists for, and a heavy small parcel would start
 * shipping for nothing.
 */
shippingRule({
  type: "volumetric_weight",
  kind: "rate",
  fields: ruleFields("volumetric_weight", [
    {
      key: "amountMinorPerKg",
      type: "integer",
      unit: "minor_per_kg",
      required: true,
      currencyKey: "currency",
    },
    // Suggested, never assumed: which divisor is right is the carrier's to say.
    { key: "divisor", type: "integer", required: true, minimum: 1, suggested: 5000 },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => {
    if (readInt(c, "amountMinorPerKg") == null) return requiredInConfig("amountMinorPerKg");
    const divisor = readInt(c, "divisor");
    // Zero or negative would divide the parcel into an infinite or negative
    // weight; there is no sensible default to fall back to, so it is refused at
    // authoring time rather than at quote time.
    if (divisor == null || divisor <= 0)
      return { key: "shipping.rule_positive_integer", params: { field: "divisor" } };
    return null;
  },
  rate: (config, ctx) => {
    const currency = typeof config.currency === "string" ? config.currency : null;
    const per = convertedAmount(ctx, readInt(config, "amountMinorPerKg") ?? 0, currency);
    const configured = readInt(config, "divisor");
    // `validate` refuses a non-positive divisor at AUTHORING time, which is
    // where it belongs. This is the read path's own answer for a rule stored
    // before that validation existed: dividing by zero gives an infinite
    // billable weight and a quote nobody can explain, so a divisor that cannot
    // divide contributes no volumetric weight at all and the parcel bills on
    // its actual mass. Degrading to the pre-M67 answer is the one failure mode
    // here that cannot overcharge a customer.
    const divisor = configured != null && configured > 0 ? configured : null;
    const volumetricGrams =
      divisor === null ? 0 : Math.ceil((totalVolumeCm3(ctx) / divisor) * 1000);
    // Missing dimensions give a volume of 0, so this is the actual weight —
    // the fallback AC 4 asks for, without a branch that could be got wrong.
    const billableGrams = Math.max(totalWeight(ctx), volumetricGrams);
    const kg = Math.ceil(billableGrams / 1000);
    return withAmount(per, per.amountMinor * kg);
  },
});

/**
 * A thing that must not be dropped (M67 T67.5 AC 6, #251).
 *
 * 🔴 What fragility CHANGES is declared here, and that is the point of the rule
 * existing at all. An attribute that reaches the engine and changes nothing is
 * worse than one that never arrived, because it looks handled: an operator
 * ticks "fragile", sees it on the product, and believes the shop is doing
 * something about it.
 *
 * What it does: a surcharge, per basket rather than per line, because the extra
 * handling is a property of the parcel and not of each item in it. A shop that
 * wants a carrier restriction instead expresses that as a GATE — the vocabulary
 * already has one — and this rule is deliberately not both.
 */
shippingRule({
  type: "fragile_surcharge",
  kind: "rate",
  buildsOnRunningFee: true,
  fields: ruleFields("fragile_surcharge", [
    { key: "amountMinor", type: "integer", unit: "minor", required: true, currencyKey: "currency" },
    { key: "currency", type: "string", source: "currencies" },
  ]),
  validate: (c) => (readInt(c, "amountMinor") == null ? requiredInConfig("amountMinor") : null),
  rate: (config, ctx, base) => {
    if (!hasFragileLine(ctx)) return { amountMinor: base };
    const currency = typeof config.currency === "string" ? config.currency : null;
    const fee = convertedAmount(ctx, readInt(config, "amountMinor") ?? 0, currency);
    return withAmount(fee, base + fee.amountMinor);
  },
});

/**
 * The rates the core ships, in the order they are defined: commerce
 * contributes them. `volumetric_weight` and `fragile_surcharge` came last, in
 * M67 T67.5 (#251).
 */
export const shippingRates: readonly ShippingRuleHandler[] = handlers;
