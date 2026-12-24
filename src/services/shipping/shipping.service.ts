import type { ShippingMethod } from "../../generated/prisma/client.js";
import { Money, type MoneyCurrency } from "../../lib/money/money.js";
import { findCountry } from "../../repositories/reference/reference.repository.js";
import {
  findExistingMethodIds,
  findRatesForZone,
  listAllZones,
  listEnabledMethods,
} from "../../repositories/shipping/shipping.repository.js";
import { getCurrencyConfig, getDefaultCurrency } from "../currency/currency.service.js";
import { findLatestExchangeRate } from "../../repositories/currency/currency.repository.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { shippingMethodTranslatable } from "../commerce/commerce.translatables.js";
import { matchZones, type Destination } from "./zone-match.js";
import { quoteShipping, type FallbackRate } from "./quote.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import type { ShippingQuote } from "./rules/types.js";
import { readInt } from "./rules/config.js";
import { resolveMethodWindow, type DeliveryWindowOffer } from "./delivery-window.service.js";
import { findInstanceForm } from "../organization/instance-references.js";
import { quoteFromCarrier } from "./carrier.service.js";
import { findDivision } from "../../repositories/geo/division.repository.js";
import { descendantPrefix } from "../tree/materialized-path.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import type { Conversion, ShippingLine, ShippingQuoteContext } from "./rules/types.js";

/** One shipping option surfaced for a destination (T29.21). */
export interface ShippingOffer {
  methodId: string;
  methodKey: string;
  title: string;
  courier: string | null;
  /** Behaviour flags — the storefront asks these, not `deliveryType` (defect 6). */
  requiresAddress: boolean;
  requiresPickupLocation: boolean;
  requiresSlot: boolean;
  /** The fee, in the ORDER currency's minor units. */
  amountMinor: number;
  currencyCode: string;
  /** True when the fee came from a converted foreign rate — a courtesy figure. */
  approximate: boolean;
  /**
   * When the oldest rate that converted it was observed — present exactly when
   * `approximate` is (#1087), as a converted price carries it (#980).
   */
  rateUsedAt?: string;
  /** The zone that priced it, and the rule types that contributed — for audit. */
  zoneKey: string | null;
  appliedRules: string[];
  taxClassKey: string | null;
  /**
   * The form the method asks its questions with, for `GET /forms/{slug}`
   * (F-203); null when it asks none. The answers go to the checkout.
   */
  formSlug: string | null;
  /** The bookable delivery calendar, when the method books slots (T29.22). */
  window: DeliveryWindowOffer | null;
  /**
   * The method's "free over X" threshold and how far this basket is from it,
   * measured as the shop's basis says. Only on a basket's quote, and only for
   * a method with such a rule.
   */
  freeShipping?: { thresholdMinor: number; remainingMinor: number };
}

export interface ShippingOffers {
  /** Home-delivery-style offers for the destination (capped per method). */
  offers: ShippingOffer[];
  /** Pickup-style offers — no address, always available, resolved same way. */
  pickup: ShippingOffer[];
  /**
   * Why there are no offers, when the shop itself turned shipping off (T29.16
   * `shipping.active`). `null`/absent on a normal resolve — an empty set with a
   * reason is different from an empty set because nothing matched a destination.
   */
  unavailableReason?: string | null;
}

/** What a caller hands in to resolve offers (T29.21). */
export interface ResolveOffersInput {
  countryCode: string;
  regionCode?: string | null;
  postcode?: string | null;
  /**
   * The destination's place, by `Division.id` (M54 T54.6). Optional, and every
   * caller that does not supply one gets exactly the matching it got before —
   * which is the compatibility guarantee, not a convenience.
   */
  divisionId?: string | null;
  locale?: string;
  /** The order currency; defaults to the instance default. */
  currency?: MoneyCurrency;
  lines?: ShippingLine[];
  subtotalMinor?: number;
  customerGroupKey?: string | null;
  /**
   * Who is asking (M63 T63.5, #526).
   *
   * 🔴 AC 4 — the ID, never a resolved benefit. A caller that could hand in
   * "this person gets free shipping" would be handing in a fact it read at
   * some earlier moment, and a member who lapsed between the quote and the
   * checkout would still be given the benefit. The entitlement is resolved
   * HERE, on every pass, so the answer is as old as the request and no older.
   */
  userId?: string | null;
  /**
   * What the basket's codes take off, in order-currency minor units. Read only
   * when the shop measures its free-shipping threshold after the discount
   * (`shipping_free_threshold_basis`); the cart's quote and the order composer
   * pass the same figure, so the two agree.
   */
  discountMinor?: number;
  /**
   * A code of the basket pays the delivery (a FREE_SHIPPING rule): every offer
   * is quoted at nothing, as checkout charges it (F-136). Only the cart's quote
   * passes it; the order composer zeroes the chosen fee itself.
   */
  freeShippingByCode?: boolean;
}

/**
 * A pure-ish currency converter closure over pre-loaded active currencies and
 * their latest rates to the order currency. Injected into the quote engine so
 * the engine stays pure.
 *
 * A converted amount carries WHEN its rate was observed (#1087), as a price
 * carries `rateUsedAt` (#980): nothing applies a maximum rate age — refusing to
 * quote is worse than quoting at an old rate — so the age is the one thing a
 * reader has to judge the figure by. An amount with no rate to convert it is
 * `unconvertible`, and the engine makes the method unavailable: it used to keep
 * the number and flag it approximate, which is a fee in a currency nobody named.
 */
async function buildConverter(
  orderCurrency: MoneyCurrency,
): Promise<ShippingQuoteContext["convert"]> {
  const { currencies } = await getCurrencyConfig();
  const byCode = new Map(currencies.map((c) => [c.code, c]));
  const now = new Date();

  // Rate lookup is async and the engine's `convert` is sync, so every active
  // currency's rate to the order currency is pre-loaded here.
  const rates = new Map<string, { value: string; at: Date }>();
  await Promise.all(
    currencies
      .filter((c) => c.code !== orderCurrency.code)
      .map(async (c) => {
        const row = await findLatestExchangeRate(c.code, orderCurrency.code, now);
        if (row) rates.set(c.code, { value: row.rate.toString(), at: row.effectiveAt });
      }),
  );

  // An instance that has configured no currency for the order — a CMS-only
  // install, whose prices resolve as entered under ISO's "no currency" `XXX`
  // (`price.service.ts`) — has nothing to convert INTO. Its fees are taken as
  // entered, as its prices are, rather than every method going unavailable
  // because no rate reaches a currency that does not exist; #851 decided an
  // unfinished setup is not blocked. `unconvertible` below is for a shop that
  // HAS the currency and lacks the rate (#1087).
  const orderCurrencyConfigured = byCode.has(orderCurrency.code);

  return (amountMinor: number, from: string): Conversion => {
    const fromCode = from.toUpperCase();
    if (fromCode === orderCurrency.code || !orderCurrencyConfigured) {
      return { amountMinor, approximate: false };
    }
    const fromCurrency = byCode.get(fromCode);
    const rate = rates.get(fromCode);
    // Never invent a rate — and never quote the unconverted figure either.
    if (!fromCurrency || !rate) return { unconvertible: true, from: fromCode };
    const converted = Money.of(amountMinor, fromCurrency).convertTo(orderCurrency, rate.value);
    return { amountMinor: converted.amountMinor, approximate: true, rateUsedAt: rate.at };
  };
}

/**
 * Localize each method's `title`/`description` for the requested locale in ONE
 * batched translation load (M28 T28.8), fallback default→base. Rate math is
 * untouched — only the display copy is translated.
 */
async function localizeMethods(
  methods: ShippingMethod[],
  locale: string,
): Promise<ShippingMethod[]> {
  if (methods.length === 0) return methods;
  const [bundle, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "shippingMethod",
      methods.map((m) => m.id),
    ),
    getDefaultLocale(),
  ]);
  return methods.map((m) =>
    mergeRecord(
      m,
      bundle.get(m.id) ?? {},
      shippingMethodTranslatable.fields,
      locale,
      defaultLocale,
    ),
  );
}

function readRules(method: ShippingMethod): { type: string; config: Record<string, unknown> }[] {
  const raw = method.rules;
  if (!Array.isArray(raw)) return [];
  const rules: { type: string; config: Record<string, unknown> }[] = [];
  for (const r of raw) {
    if (typeof r !== "object" || r === null || Array.isArray(r)) continue;
    const row = r as Record<string, unknown>;
    if (typeof row.type !== "string") continue;
    const config =
      typeof row.config === "object" && row.config !== null && !Array.isArray(row.config)
        ? (row.config as Record<string, unknown>)
        : {};
    rules.push({ type: row.type, config });
  }
  return rules;
}

/** The carrier key of a method's `provider_quote` rule, if it has one (T29.23). */
function providerQuoteCarrier(
  rules: { type: string; config: Record<string, unknown> }[],
): string | null {
  const rule = rules.find((r) => r.type === "provider_quote");
  const key = rule?.config.carrierKey;
  return typeof key === "string" && key.length > 0 ? key : null;
}

/**
 * Resolve the shipping choices for a destination (M29 T29.21). Every method is
 * quoted through the rule engine against the best-matching zone; the "EU ships
 * free" behaviour is now a union zone with a flat-0 rate, not code (AC12). An
 * unmodelled destination yields no offers, never an error (AC11).
 */
/**
 * Free delivery, because of who is asking (M63 T63.5, #526).
 *
 * ## Set to zero. Never subtract.
 *
 * AC 7's risk is the one this shape removes: free shipping arriving from two
 * directions — the EU zone's own free rate and a member benefit — and producing
 * a negative line in production and in no test. A discount would do that. This
 * cannot, because it does not know or care what the fee was.
 *
 * ## Which reason wins, declared
 *
 * The method's own. An offer that is already free was already free for a
 * reason the shop configured, and telling a member their €0 EU delivery is a
 * membership benefit would be a claim about why they are not paying that the
 * shop did not make — and one they would notice the day they let the
 * membership lapse and delivery stayed free. The benefit's reason appears only
 * where it actually changed something.
 *
 * ## What it is NOT
 *
 * It does not make a method AVAILABLE. A gate that refused the method still
 * refuses it: a member who cannot ship to their country cannot ship to their
 * country for free.
 */
export function memberShipping(
  quote: ShippingQuote,
  entitlements: ReadonlySet<string>,
): ShippingQuote {
  if (!quote.available || quote.amountMinor === 0) return quote;
  if (!entitlements.has("fulfilment.free_shipping")) return quote;
  return {
    ...quote,
    amountMinor: 0,
    // Named, because a free line the customer cannot explain is a support
    // ticket (AC 3) — and because the applied-rules list is what the order
    // records, so the reason survives into the receipt.
    reasons: [...quote.reasons, { key: "shipping.member_free" }],
    appliedRules: [...quote.appliedRules, "membership:free_shipping"],
  };
}

/**
 * The methods a shop's allow-list names that still exist, or null when it narrows nothing.
 *
 * An id of a method that was deleted used to stay in the list and keep it non-empty, so every method
 * that still existed was refused (F-495). Such an id is ignored; a list left with no live id narrows
 * nothing. Checkout asks the same question, so the offers and the order cannot disagree.
 */
export async function liveAllowedMethodIds(allowed: unknown): Promise<Set<string> | null> {
  if (!Array.isArray(allowed) || allowed.length === 0) return null;
  const ids = allowed.filter((id): id is string => typeof id === "string");
  const live = await findExistingMethodIds(ids);
  return live.size > 0 ? live : null;
}

export async function resolveShippingOffers(input: ResolveOffersInput): Promise<ShippingOffers> {
  const country = input.countryCode.trim().toUpperCase();
  // 🔴 AC 4 — resolved on THIS pass, from the id, never carried in. A benefit
  // captured at quote time and honoured at checkout is money given away by a
  // stale read, and the window is exactly as long as somebody's checkout.
  const memberKeys = input.userId
    ? (await resolveEntitlements(input.userId)).keys
    : new Set<string>();
  const orderCurrency = input.currency ??
    (await getDefaultCurrency().catch(() => null)) ?? {
      code: "EUR",
      minorUnit: 2,
    };

  const [methodsRaw, zones, countryRow, convert, saleRules] = await Promise.all([
    listEnabledMethods(),
    listAllZones(),
    findCountry(country),
    buildConverter(orderCurrency),
    resolveSaleRules(PRODUCT_TYPE_KEY),
  ]);

  // The shop can switch shipping off entirely, or narrow the methods it offers
  // (T29.16). Both are enforced HERE so the public offers endpoint and checkout
  // — the only two callers — obey the same rule; a hidden method is never merely
  // hidden. `shipping_active === false` yields an empty set WITH a reason.
  const sale = saleRules.values;
  if (sale.shipping_active === false) {
    return { offers: [], pickup: [], unavailableReason: "shipping.inactive" };
  }
  const allowedMethodIds = await liveAllowedMethodIds(sale.shipping_allowed_methods);

  const methods = (await localizeMethods(methodsRaw, input.locale ?? "en")).filter(
    (m) => !allowedMethodIds || allowedMethodIds.has(m.id),
  );

  // Resolved HERE and injected, exactly as `isUnionMember` is (T54.6): the
  // matcher stays pure, and the one query it would otherwise have hidden is
  // visible at the boundary. `descendantPrefix` appends the division's own id,
  // because a zone naming the exact place an address sits in must match it.
  const division = input.divisionId ? await findDivision(input.divisionId) : null;

  const dest: Destination = {
    countryCode: country,
    regionCode: input.regionCode ?? null,
    postcode: input.postcode ?? null,
    isUnionMember: countryRow?.isEu ?? false,
    divisionPath: division ? descendantPrefix(division) : null,
  };
  const matchedZones = matchZones(zones, dest);
  const matched = matchedZones[0] ?? null;

  // The sum a "free over X" is measured against: the basket before its codes'
  // discount (the default, and what it always was), or after it where the shop
  // says so. The same here for the cart's quote and for checkout.
  const subtotalMinor = input.subtotalMinor ?? 0;
  const thresholdSubtotalMinor =
    sale.shipping_free_threshold_basis === "after_discount"
      ? Math.max(0, subtotalMinor - (input.discountMinor ?? 0))
      : subtotalMinor;
  const ctx: ShippingQuoteContext = {
    currency: orderCurrency,
    destination: { countryCode: country, regionCode: dest.regionCode, postcode: dest.postcode },
    lines: input.lines ?? [],
    subtotalMinor,
    customerGroupKey: input.customerGroupKey ?? null,
    convert,
    thresholdSubtotalMinor,
  };

  // The flat rates of every zone the destination falls in, best zone first. A method is priced by
  // the best zone that has a rate for it, so a narrow zone (one island's postcodes) does not hide the
  // methods only its country zone prices (F-498).
  const ratesByZone = await Promise.all(
    matchedZones.map(async ({ zone }) => ({
      zoneId: zone.id,
      rates: new Map((await findRatesForZone(zone.id)).map((r) => [r.methodId, r])),
    })),
  );
  const rateFor = (methodId: string) => {
    for (const { zoneId, rates } of ratesByZone) {
      const rate = rates.get(methodId);
      if (rate) return { rate, zoneId };
    }
    return null;
  };

  const offers: ShippingOffer[] = [];
  const pickup: ShippingOffer[] = [];

  for (const method of methods) {
    // A pickup-style method charges nothing and is always available; a method
    // that charges a rate needs a matched zone (or a rate rule) to be priced.
    // The `deliveryType` fallback keeps a method created with only the legacy
    // enum (and default flags) behaving as pickup.
    const isPickup =
      method.requiresPickupLocation ||
      !method.chargesRate ||
      method.deliveryType === "PRIVATE_PICKUP";

    if (!isPickup && !matched) continue; // no zone, no charged offer (AC11)

    const priced = rateFor(method.id);
    const rateRow = priced?.rate as { amountMinor: number; currencyCode: string } | undefined;
    // A pickup-style method is free; a charged method falls back to its
    // per-zone rate row, or is unpriced (⇒ unavailable, never €0).
    const fallback: FallbackRate | null = isPickup
      ? { amountMinor: 0, currency: orderCurrency.code }
      : rateRow
        ? { amountMinor: rateRow.amountMinor, currency: rateRow.currencyCode }
        : null;

    const rules = readRules(method);
    // How far the basket is from the method's "free over X", for a storefront's
    // "n more for free shipping". Only where a basket was quoted: the public
    // offers have no basket to be short of anything.
    const freeOver = rules.find((rule) => rule.type === "free_over_threshold");
    const thresholdMinor = freeOver ? readInt(freeOver.config, "thresholdMinor") : null;
    const freeShipping =
      thresholdMinor !== null && input.subtotalMinor !== undefined
        ? {
            thresholdMinor,
            remainingMinor: Math.max(0, thresholdMinor - thresholdSubtotalMinor),
          }
        : null;
    const window = method.requiresSlot ? await resolveMethodWindow(method) : null;
    // Read softly: a form that is gone is refused at the checkout, by name.
    const formSlug = method.formId ? ((await findInstanceForm(method.formId))?.slug ?? null) : null;
    const buildOffer = (
      raw: ReturnType<typeof quoteShipping>,
      over: Partial<Pick<ShippingOffer, "methodKey" | "title">> = {},
    ): ShippingOffer => {
      // Applied HERE rather than at each of the three call sites below, so a
      // fourth one cannot forget it. The pure engine stays pure: it prices the
      // method, and who is asking is not one of its inputs.
      const member = memberShipping(raw, memberKeys);
      // A code that pays the delivery, as checkout charges it (F-136): the
      // basket's quote said the full fee while checkout charged nothing.
      const quote =
        input.freeShippingByCode && member.amountMinor > 0
          ? {
              ...member,
              amountMinor: 0,
              appliedRules: [...member.appliedRules, "coupon:free_shipping"],
            }
          : member;
      return {
        methodId: method.id,
        methodKey: over.methodKey ?? method.key,
        title: over.title ?? method.title,
        courier: method.courier,
        requiresAddress: method.requiresAddress,
        requiresPickupLocation: method.requiresPickupLocation,
        requiresSlot: method.requiresSlot,
        amountMinor: quote.amountMinor,
        currencyCode: orderCurrency.code,
        approximate: quote.approximate,
        ...(quote.rateUsedAt ? { rateUsedAt: quote.rateUsedAt.toISOString() } : {}),
        zoneKey: isPickup ? null : (priced?.zoneId ?? matched?.zone.id ?? null),
        appliedRules: quote.appliedRules,
        taxClassKey: method.taxClassKey,
        formSlug,
        // Only a slot-booking method carries a calendar; everything else is null,
        // so the storefront shows a date picker exactly when there is one (AC6).
        window,
        ...(freeShipping ? { freeShipping } : {}),
      };
    };

    // A method priced by a carrier (T29.23): its live quotes are resolved here,
    // upstream of the pure engine, and fan out to one offer per service. No
    // carrier / no quotes ⇒ the pure rule makes it unavailable (dropped), never
    // a crash (AC2).
    const carrierKey = providerQuoteCarrier(rules);
    if (carrierKey) {
      const carrierQuotes = await quoteFromCarrier(carrierKey, {
        destination: ctx.destination,
        totalWeightGrams: ctx.lines.reduce((g, l) => g + l.weightGrams * l.quantity, 0),
        // The parcel, not just its mass (M67 T67.5 AC 8). A carrier billing on
        // dimensional weight quotes a different box without it.
        totalVolumeCm3: ctx.lines.reduce(
          (v, l) => v + (l.lengthMm / 10) * (l.widthMm / 10) * (l.heightMm / 10) * l.quantity,
          0,
        ),
        fragile: ctx.lines.some((l) => l.fragile),
        subtotalMinor: ctx.subtotalMinor,
        currencyCode: orderCurrency.code,
      });
      if (!carrierQuotes || carrierQuotes.length === 0) {
        const quote = quoteShipping(rules, { ...ctx, carrierQuote: null }, fallback);
        if (quote.available) (isPickup ? pickup : offers).push(buildOffer(quote));
        continue;
      }
      // The method's own limit on its own services (F-143). It used to be the
      // smallest limit of ANY method, cutting the whole list: one method's
      // limit hid the others and made them impossible to order.
      let listed = 0;
      for (const cq of carrierQuotes) {
        if (method.maxOffers != null && listed >= method.maxOffers) break;
        const passCtx = {
          ...ctx,
          carrierQuote: { amountMinor: cq.amountMinor, currency: cq.currencyCode },
        };
        const quote = quoteShipping(rules, passCtx, fallback);
        if (!quote.available) continue;
        listed += 1;
        (isPickup ? pickup : offers).push(
          buildOffer(quote, {
            methodKey: `${method.key}:${cq.serviceKey}`,
            title: `${method.title} — ${cq.serviceName}`,
          }),
        );
      }
      continue;
    }

    const quote = quoteShipping(rules, ctx, fallback);
    if (!quote.available) continue;
    (isPickup ? pickup : offers).push(buildOffer(quote));
  }

  return { offers, pickup };
}
