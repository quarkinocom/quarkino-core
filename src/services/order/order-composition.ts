import type { DeliveryType, ShippingMethod } from "../../generated/prisma/client.js";
import {
  findOutgoingReferences,
  findProductEntriesByIds,
  type ProductEntryRow,
} from "../../repositories/cart/cart.repository.js";
import {
  findMethodById,
  listEnabledMethods,
} from "../../repositories/shipping/shipping.repository.js";
import {
  liveAllowedMethodIds,
  resolveShippingOffers,
  type ShippingOffer,
  type ShippingOffers,
} from "../shipping/shipping.service.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { buildShippingLine } from "../shipping/shipping-line.js";
import {
  resolveDeliverySelection,
  type DeliverySelection,
} from "../shipping/delivery-window.service.js";
import {
  computeOrderMoney,
  type OrderMoney,
  type OrderMoneyLineResult,
} from "../checkout/order-money.js";
import { getWorkflowVersion, initialStateKey } from "./workflow/workflow.service.js";
import {
  resolveTaxContext,
  type TaxContext,
  type TaxSnapshot,
} from "../commerce/tax/tax-context.service.js";
import type { TaxAddress } from "../commerce/tax/types.js";
import {
  buildOrderRulesSnapshot,
  type DiscretionaryPricing,
  type ShippingDecision,
} from "./order-rules-snapshot.js";
import type { CouponRedemptionBasis, OrderRulesSnapshot } from "./order-rules-snapshot.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import {
  basketRequiresShipping,
  requireLineKind,
  type ProductKind,
} from "../catalog/product-kind.js";
import type { LineKind } from "../../modules/commerce/public/line-kinds.js";
import {
  DEFAULT_SUPPLY_KIND,
  suppliesGoods,
  type SupplyEvidence,
  type SupplyKind,
} from "../commerce/tax/place-of-supply.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import type { PriceContext } from "../catalog/price-resolver.js";
import type { MoneyCurrency } from "../../lib/money/money.js";
import { BadRequestError, ValidationError } from "../../utils/app-error.js";

/**
 * The shared order-composition pipeline (M39 T39.1a).
 *
 * An order used to be able to come into existence in exactly one place — a
 * four-hundred-line `createOrderFromCart` that *was* the pricing rules. The
 * order desk needs the same rules from a second entry point, and a second
 * creation path written beside the first diverges: not immediately, but at the
 * third change to tax or shipping that only one of them receives.
 *
 * So the rules live here, once, and both paths are callers. The pipeline takes
 * an explicit input — a buyer, some lines, an address, a shipping selection, a
 * discount — and answers with the resolved money, the tax contexts, the
 * shipping decision and the rules snapshot. Deliberately **not** a cart: a cart
 * is one source of lines, not the only one.
 *
 * It **writes nothing**. Every hold, every wallet movement and every row
 * belongs to the adapter that called it, which is what lets the desk compose
 * the same order twice — once to show the operator, once to commit it — with no
 * side effect in between.
 */

/**
 * One line to be priced. `id` is the caller's own stable key: the checkout
 * adapter uses the product entry id (which is what the cart keys lines by), the
 * desk uses the draft line id. It travels through the money computation and
 * comes back on {@link OrderComposition.lineMoney}, so neither caller has to
 * match results up by position.
 */
export interface OrderCompositionLine {
  id: string;
  /** The catalogue entry, or null for a line that has no catalogue origin. */
  productEntryId: string | null;
  /**
   * How many, in the unit's declared increment (M38 T38.1d). The money is
   * `unitPriceMinor × quantity`, so a line can mean several of something —
   * which is what a free line for "3 hours of restoration" needs, and what
   * keeps M38's quantity from forcing a second extraction (AC7).
   */
  quantity: number;
  unitPriceMinor: number;
  /** What the line IS, for place-of-supply and shipping (M29 T29.15): the name it is stored under. */
  kind: ProductKind;
  /**
   * The kind `kind` names, when the caller has resolved it (M76 T76.5): a cart
   * line carries it, and a draft's is resolved where its lines are read.
   * Absent, the name is looked up here, and a kind whose module is off is
   * refused (503) before anything is held or charged.
   */
  lineKind?: LineKind;
  /** The line's own tax class; absent ⇒ the order's default. */
  taxClassKey?: string;
}

/** Where the order is going and how, as the caller has it so far. */
export interface OrderCompositionShipping {
  methodId?: string | undefined;
  /** Which of the method's offers, by the offer's `methodKey`; needed when it has several. */
  methodKey?: string | null | undefined;
  address?: AddressSnapshot | null;
  deliverySlotId?: string | null;
  deliveryDate?: string | null;
  deliveryFormAnswers?: Record<string, unknown> | null;
}

export interface AddressSnapshot {
  /** The buyer's own name for it ("Home"), as their checkout sent it. Shown to them alone. */
  label?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  address1: string;
  address2?: string | null;
  city: string;
  province?: string | null;
  zip: string;
  countryCode: string;
  phone?: string | null;
  /** The second number and the map pin, as the address gave them (#66): what the courier uses. */
  secondPhone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /**
   * The place this address resolves to, by `Division.id` (M54 T54.5/T54.6).
   * Optional and frozen onto the order beside the free text, so a quote can be
   * re-explained later from the snapshot rather than from a tree that has since
   * been curated.
   */
  divisionId?: string | null;
}

/** The items of location evidence a caller can hold before payment. */
export interface CustomerLocation {
  /** The country the customer says they are billed in. */
  billingCountry?: string | null;
  /** The country the edge reports the request came from; never looked up here. */
  ipCountry?: string | null;
}

export interface OrderCompositionInput {
  /** The buyer, when there is an account; guests compose the same way. */
  userId: string | null;
  currency: MoneyCurrency;
  /** What decided the prices — frozen onto the order's rules snapshot. */
  priceContext: PriceContext;
  lines: OrderCompositionLine[];
  /** Everything already taken off by codes and campaigns, in minor units. */
  discountMinor: number;
  couponCodes: string[];
  /** One of the codes pays the delivery (F-136): the chosen method costs nothing. */
  freeShipping?: boolean;
  /** Which rulebook version each code was redeemed under (M55 T55.4b, #687). */
  couponVersions?: CouponRedemptionBasis[];
  /**
   * What an OPERATOR decided rather than what the rules did (M39 T39.3a).
   * Frozen onto the rules snapshot so an invoice reprinted a year later can
   * explain why it is less than the catalogue.
   */
  discretionary?: DiscretionaryPricing | null;
  shipping?: OrderCompositionShipping;
  /**
   * Where the customer is, as far as the caller can say (#1324): the evidence
   * a download or a service is taxed on, since neither has a delivery address
   * (Implementing Regulation 282/2011, Art. 24a to 24f). Frozen onto the tax
   * snapshot of every supply that reads it.
   */
  customerLocation?: CustomerLocation;
  /**
   * Whether a basket that needs a courier must already have chosen one.
   *
   * `true` — the default, and what checkout and finalisation pass — is the rule
   * that has always applied: no method, no order. A DRAFT (M39 T39.1b) passes
   * `false`, because an operator builds an order in pieces and the address
   * usually arrives after the basket does. The fee is then zero and the
   * shipping decision is absent, which is honest: nothing has been quoted.
   *
   * The GATE does not move — finalisation re-composes with `true`, so a draft
   * with no courier cannot become an order (T39.1g). What moves is when the
   * question is asked.
   */
  requireShippingSelection?: boolean;
}

/** How the fee, the destination and the delivery slot resolved. */
export interface OrderCompositionShippingResult {
  amountMinor: number;
  /** The destination snapshot, or null when nothing is being sent. */
  shipTo: AddressSnapshot | null;
  deliveryType: DeliveryType;
  /** What the order calls it: the method, or the carrier service chosen under it. */
  methodTitle: string | null;
  method: ShippingMethod | null;
  /** How the fee was decided, for the rules snapshot (T29.21). */
  decision: ShippingDecision | null;
  /** The slot + per-method answers, validated here and booked by the caller. */
  delivery: DeliverySelection | null;
}

export interface OrderComposition {
  money: OrderMoney;
  /** Per-line money, keyed by {@link OrderCompositionLine.id}. */
  lineMoney: Map<string, OrderMoneyLineResult>;
  /** The goods' context, and the courier's fee's. */
  taxContext: TaxContext;
  /**
   * The explanation the order records as its own (#1316): the goods' where the
   * basket holds goods, and otherwise that of the supply its lines were taxed
   * as. What `Order.taxSnapshot` is written from.
   */
  taxSnapshot: TaxSnapshot;
  /**
   * The context of every other supply the basket holds, by supply (M29 T29.15
   * AC3, #1301): each line is taxed by its own supply's rule.
   */
  taxContexts: Partial<Record<SupplyKind, TaxContext>>;
  shipping: OrderCompositionShippingResult;
  rulesSnapshot: OrderRulesSnapshot | null;
  /** Where an order created from this composition starts (T29.13). */
  stateKey: string;
  workflowVersion: number;
  /** Whether anything in the basket has to be sent somewhere. */
  requiresShipping: boolean;
  /** The catalogue rows behind the lines, so callers need no second query. */
  entries: Map<string, ProductEntryRow>;
  /**
   * The shop's resolved sale rules, handed back rather than re-read: an adapter
   * that needs one more of them (checkout asks whether the wallet may pay) gets
   * the same values the pricing was decided under, not a second lookup that
   * could answer differently.
   */
  saleValues: Record<string, unknown>;
  /**
   * This order is being placed by somebody entitled to priority handling
   * (M63 T63.5, #526). Written onto the order and never read again.
   */
  priorityHandling: boolean;
}

/** A two-letter country, upper-cased; anything else is no evidence. */
function countryOf(value: string | null | undefined): string | null {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

function isValidAddress(a: AddressSnapshot | undefined | null): a is AddressSnapshot {
  return Boolean(a && a.address1 && a.city && a.zip && a.countryCode);
}

/** Whether a chosen method is within the shop's allow-list (empty ⇒ all; deleted methods ignored). */
async function methodAllowed(allowed: unknown, methodId: string): Promise<boolean> {
  const live = await liveAllowedMethodIds(allowed);
  return !live || live.has(methodId);
}

/**
 * The address fields the shop can mark mandatory (T29.16 `customer` panel),
 * mapped to the snapshot the buyer submits. Anything else is enforced by the
 * address core (`isValidAddress`) or the account itself.
 */
const REQUIRABLE_FIELD_ACCESSORS: Record<string, (a: AddressSnapshot | undefined) => unknown> = {
  first_name: (a) => a?.firstName,
  last_name: (a) => a?.lastName,
  company: (a) => a?.company,
  phone: (a) => a?.phone,
};

/** The shop-required customer fields a submitted address does not satisfy (pure). */
export function missingRequiredCustomerFields(
  required: unknown,
  address: AddressSnapshot | undefined,
): string[] {
  if (!Array.isArray(required) || required.length === 0) return [];
  const missing: string[] = [];
  for (const field of required) {
    const read = typeof field === "string" ? REQUIRABLE_FIELD_ACCESSORS[field] : undefined;
    if (!read) continue;
    const value = read(address);
    if (typeof value !== "string" || value.trim() === "") missing.push(field as string);
  }
  return missing;
}

/** Refuse composition (422) when a shop-required customer field is missing. */
function assertRequiredCustomerFields(
  required: unknown,
  address: AddressSnapshot | undefined,
): void {
  const missing = missingRequiredCustomerFields(required, address);
  if (missing.length === 0) return;
  const fields: Record<string, string> = {};
  for (const field of missing) fields[field] = "checkout.field_required";
  throw new ValidationError(fields, { messageKey: "validation.failed" });
}

/**
 * Whether goods sent by this method need an address to go to. The
 * `deliveryType` half keeps a pickup method created with only the legacy enum
 * (default flags) from demanding one.
 */
const methodNeedsAddress = (
  method: Pick<ShippingMethod, "requiresAddress" | "deliveryType">,
): boolean => method.requiresAddress && method.deliveryType !== "PRIVATE_PICKUP";

/**
 * What the shop offers to carry THIS basket (M29 T29.21): the one question the
 * order asks of the method it was given, and a desk asks to know which it may
 * give (#222), so a listed option cannot be one the composition refuses.
 */
async function basketShippingOffers(
  input: Pick<OrderCompositionInput, "lines" | "currency" | "priceContext" | "userId"> &
    Partial<Pick<OrderCompositionInput, "discountMinor">>,
  kinds: readonly LineKind[],
  entries: ReadonlyMap<string, ProductEntryRow>,
  to: {
    /** Where the goods go; null for a method that needs no address. */
    shipTo: AddressSnapshot | null;
    /** The address the order holds, whichever method is asked about. */
    address: AddressSnapshot | null;
    locale?: string;
  },
): Promise<ShippingOffers> {
  const { shipTo, address } = to;
  // What each product is filed under, as a code's scope reads it (F-141): the
  // category rules were asked about lines with no category at all.
  const collections = new Map<string, string[]>();
  for (const edge of await findOutgoingReferences([...entries.keys()])) {
    collections.set(edge.fromEntryId, [
      ...(collections.get(edge.fromEntryId) ?? []),
      edge.toEntryId,
    ]);
  }
  const lines = input.lines
    .filter((_line, index) => kinds[index]!.requiresShipping)
    .map((line) =>
      buildShippingLine({
        productId: line.productEntryId ?? line.id,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        kind: line.kind,
        collectionIds: collections.get(line.productEntryId ?? "") ?? [],
        data: (line.productEntryId ? entries.get(line.productEntryId)?.data : null) ?? null,
      }),
    );
  return resolveShippingOffers({
    countryCode: shipTo?.countryCode ?? address?.countryCode ?? "",
    regionCode: shipTo?.province ?? null,
    postcode: shipTo?.zip ?? null,
    // The fifth match dimension (T54.6). Absent on every address written
    // before M54, and absent means the destination matches exactly as it did.
    divisionId: shipTo?.divisionId ?? address?.divisionId ?? null,
    currency: input.currency,
    lines,
    subtotalMinor: lines.reduce((s, l) => s + l.unitPriceMinor * l.quantity, 0),
    // Read only when the shop measures its free-shipping threshold after the
    // codes' discount; the same figure the basket's quote passes.
    ...(input.discountMinor !== undefined ? { discountMinor: input.discountMinor } : {}),
    ...(input.priceContext.group ? { customerGroupKey: input.priceContext.group.key } : {}),
    // 🔴 T63.5 AC 4 and AC 6 — the ID, so the benefit is re-evaluated at the
    // moment it is APPLIED rather than carried from the quote the storefront
    // showed. And the same call the storefront makes, which is what makes the
    // operator desk and the storefront one rule rather than two: this
    // function composes both.
    ...(input.userId ? { userId: input.userId } : {}),
    ...(to.locale ? { locale: to.locale } : {}),
  });
}

/** What may carry an order that is still being put together (#222). */
export interface OrderShippingOptions extends ShippingOffers {
  /** False when nothing in the basket is sent: the order takes no method. */
  needsShipping: boolean;
  /** No whole address yet: only the methods that need none are listed. */
  addressMissing: boolean;
}

/**
 * The methods `composeOrder` would accept for this basket and address, each at
 * the fee it would charge. Reads only.
 */
export async function listOrderShippingOptions(
  input: Pick<
    OrderCompositionInput,
    "lines" | "currency" | "priceContext" | "userId" | "freeShipping"
  > &
    Partial<Pick<OrderCompositionInput, "discountMinor">>,
  address: AddressSnapshot | null,
  locale: string,
): Promise<OrderShippingOptions> {
  const kinds = input.lines.map((line) => line.lineKind ?? requireLineKind(line.kind));
  const usable = isValidAddress(address) ? address : null;
  const none = { offers: [], pickup: [], unavailableReason: null } satisfies ShippingOffers;
  if (!basketRequiresShipping(kinds)) {
    return { needsShipping: false, addressMissing: usable === null, ...none };
  }
  // Said by the shop's own rule, as the order is refused by it, so it is said
  // also where no method exists to be asked about.
  if ((await resolveSaleRules(PRODUCT_TYPE_KEY)).values.shipping_active === false) {
    return {
      needsShipping: true,
      addressMissing: usable === null,
      ...none,
      unavailableReason: "shipping.inactive",
    };
  }
  const rows = await findProductEntriesByIds(
    input.lines.map((line) => line.productEntryId).filter((id): id is string => id !== null),
  );
  const entries = new Map(rows.map((row) => [row.id, row]));
  const needsAddress = new Map(
    (await listEnabledMethods()).map((method) => [method.id, methodNeedsAddress(method)]),
  );
  const ask = async (shipTo: AddressSnapshot | null, addressed: boolean) => {
    const found = await basketShippingOffers(input, kinds, entries, { shipTo, address, locale });
    const mine = (offers: ShippingOffer[]) =>
      offers
        .filter((offer) => needsAddress.get(offer.methodId) === addressed)
        // A free-shipping code takes the fee away, as it does on the order (F-136).
        .map((offer) => (input.freeShipping ? { ...offer, amountMinor: 0 } : offer));
    return { ...found, offers: mine(found.offers), pickup: mine(found.pickup) };
  };
  // A method that needs no address is quoted without one, as the order quotes it.
  const methods = [...needsAddress.values()];
  const sent = usable && methods.includes(true) ? await ask(usable, true) : none;
  const collected = methods.includes(false) ? await ask(null, false) : none;
  return {
    needsShipping: true,
    addressMissing: usable === null,
    offers: [...sent.offers, ...collected.offers],
    pickup: [...sent.pickup, ...collected.pickup],
    unavailableReason: null,
  };
}

/**
 * Prices a prospective order, end to end, without writing anything.
 *
 * The order of the work is the order the rules depend on each other in: the
 * shop's sale rules first (they decide who may buy what and what may ship),
 * then the destination and the courier, then tax against that destination, then
 * the money, then the snapshot that freezes all of it.
 */
export async function composeOrder(input: OrderCompositionInput): Promise<OrderComposition> {
  const { currency, userId } = input;
  const selection = input.shipping ?? {};

  // The shop's sale rules, read once and reused: they decide digital access,
  // which customer details are mandatory, and whether/what may be shipped
  // (M29 T29.16). One cached lookup, not one per concern.
  const saleValues = (await resolveSaleRules(PRODUCT_TYPE_KEY)).values;

  // Each line's kind (M76 T76.5).
  const kinds = input.lines.map((line) => line.lineKind ?? requireLineKind(line.kind));

  // --- digital lines: may this buyer have them? (M29 T29.15 AC6) -------------
  // Asked before anything is held or charged. A shop that requires an account
  // for files is protecting the buyer's own access to them: a guest has no
  // library to come back to when the link expires.
  const needsAccount = kinds.some((kind) => kind.needsAccount);
  if (needsAccount && !userId && saleValues.require_account !== false) {
    throw new BadRequestError({ messageKey: "checkout.digital_requires_account" });
  }

  // --- required customer details (M29 T29.16 AC8) ----------------------------
  // The shop can insist on fields beyond the address core; a missing one comes
  // back per-field so the storefront can point at it, and the order is refused.
  // Not asked of a draft (F-125), which is opened before anybody has an address
  // to type: finalisation composes with the requirement on and asks it then.
  if (input.requireShippingSelection !== false) {
    assertRequiredCustomerFields(
      saleValues.customer_required_fields,
      selection.address ?? undefined,
    );
  }

  // Entries are loaded once, up front: their weights feed the shipping quote
  // (T29.21) and their references the order lines. A line with no catalogue
  // origin — a free line (T39.2a) — simply has none to load.
  const entryRows = await findProductEntriesByIds(
    input.lines.map((line) => line.productEntryId).filter((id): id is string => id !== null),
  );
  const entries = new Map(entryRows.map((row) => [row.id, row]));

  // Whether a courier is needed at all is decided by the BASKET, not by the
  // request: an all-digital order that sent a method id must not be charged for
  // it, and one that sent none must not be refused (M29 T29.15 AC1).
  const needsShipping = basketRequiresShipping(kinds);

  let shippingCents = 0;
  let shipTo: AddressSnapshot | null = null;
  let deliveryType: DeliveryType = "DIGITAL";
  let method: ShippingMethod | null = null;
  // The service's own name, where a carrier gave the method several.
  let methodTitle: string | null = null;
  let shippingDecision: ShippingDecision | null = null;
  let deliverySelection: DeliverySelection | null = null;

  const requireShipping = input.requireShippingSelection !== false;

  if (needsShipping && (requireShipping || selection.methodId)) {
    // The shop may have shipping switched off, or narrowed to a set of methods
    // (M29 T29.16 AC2/AC3). Enforced server-side, ahead of the quote — hiding an
    // option in the panel is never its only enforcement.
    if (saleValues.shipping_active === false) {
      throw new ValidationError(
        { shippingMethodId: "shipping.inactive" },
        { messageKey: "shipping.inactive" },
      );
    }
    if (!selection.methodId) {
      throw new BadRequestError({ messageKey: "checkout.shipping_option_invalid" });
    }
    if (!(await methodAllowed(saleValues.shipping_allowed_methods, selection.methodId))) {
      throw new ValidationError(
        { shippingMethodId: "shipping.method_not_allowed" },
        { messageKey: "shipping.method_not_allowed" },
      );
    }
    method = await findMethodById(selection.methodId);
    if (!method || !method.enabled)
      throw new BadRequestError({ messageKey: "checkout.shipping_option_invalid" });
    deliveryType = method.deliveryType;

    // Behaviour comes from the method's FLAGS now, not a literal (defect 6).
    const needsAddress = methodNeedsAddress(method);
    if (needsAddress && !isValidAddress(selection.address)) {
      throw new BadRequestError({ messageKey: "checkout.shipping_address_required" });
    }
    shipTo = needsAddress ? (selection.address ?? null) : null;

    // Quote the CHOSEN method against the real destination and basket. The fee
    // is always recomputed here, never taken from the request (AC10).
    const { offers, pickup } = await basketShippingOffers(input, kinds, entries, {
      shipTo,
      address: selection.address ?? null,
    });
    // A carrier turns one method into several services that share its id (F-140).
    // The first one used to be taken, at its price, whichever was picked.
    const ofMethod = [...offers, ...pickup].filter((offer) => offer.methodId === method!.id);
    if (ofMethod.length > 1 && !selection.methodKey) {
      throw new ValidationError(
        { shippingMethodKey: "checkout.shipping_service_required" },
        { messageKey: "checkout.shipping_service_required" },
      );
    }
    const chosen = selection.methodKey
      ? ofMethod.find((offer) => offer.methodKey === selection.methodKey)
      : ofMethod[0];
    if (!chosen) {
      throw new BadRequestError({ messageKey: "checkout.shipping_option_unavailable" });
    }
    if (chosen.methodKey !== method.key) methodTitle = chosen.title;
    shippingCents = input.freeShipping ? 0 : chosen.amountMinor;
    shippingDecision = {
      methodKey: chosen.methodKey,
      zoneKey: chosen.zoneKey,
      appliedRules: chosen.appliedRules,
      amountMinor: shippingCents,
      ...(chosen.taxClassKey ? { taxClassKey: chosen.taxClassKey } : {}),
    };

    // The delivery slot + per-method form are validated here; the slot is only
    // BOOKED by the caller, atomically inside the order transaction (T29.22).
    deliverySelection = await resolveDeliverySelection(method, {
      deliverySlotId: selection.deliverySlotId ?? null,
      deliveryDate: selection.deliveryDate ?? null,
      deliveryFormAnswers: selection.deliveryFormAnswers ?? null,
    });
  }
  // Nothing to send: no method, no address, no fee (AC1). The digital lines in
  // a MIXED basket contribute nothing to the fee either — the courier is being
  // paid to carry the physical lines, which is all it is carrying (AC2).
  else if (needsShipping && isValidAddress(selection.address)) {
    // A DRAFT that knows where it is going but has not chosen a courier yet
    // (M39 T39.1f). The destination is a fact about the order, not about the
    // method, so tax resolves against it either way — otherwise an operator
    // would type a New York address, see Italian VAT, and only find out at
    // finalisation. No fee is quoted, because nothing has been quoted.
    //
    // Confined to the deferred path on purpose: with `requireShippingSelection`
    // on, a shipping basket always took the branch above, and an ALL-DIGITAL
    // basket deliberately resolves tax with no destination — reaching for the
    // address there would change what checkout charges for a file.
    shipTo = selection.address;
  }

  // --- money (M29 T29.14) ----------------------------------------------------
  // The cart quoted at the shop's own establishment because it had no address.
  // An order knows where it is going, so the tax is re-resolved against the real
  // destination — which is the point at which reverse charge, an export or
  // another zone's rate can finally be decided.
  const destination: TaxAddress | null = shipTo
    ? {
        countryCode: shipTo.countryCode,
        ...(shipTo.province ? { regionCode: shipTo.province } : {}),
        ...(shipTo.zip ? { postcode: shipTo.zip } : {}),
      }
    : null;

  const groupTaxExempt = input.priceContext.group
    ? { groupTaxExempt: input.priceContext.group.taxExempt }
    : {};

  /**
   * Every tax class this order actually references (#550).
   *
   * `resolveTaxContext` resolves rates only for the class keys it is handed —
   * plus the default — and until this was passed, nobody handed it any. A
   * shipping method declaring its own class (M29 T29.21 AC8) and a line naming
   * one both reached `computeTax`, found no rate under that key, and fell back
   * to the shop's default. The feature read as working and charged the wrong
   * rate, which is the worst of the three possible outcomes.
   *
   * Collected from the lines and the resolved shipping decision, so one pass
   * resolves them all — the reason the parameter takes a list rather than being
   * asked per line.
   */
  const classKeys = [
    ...new Set(
      [...input.lines.map((line) => line.taxClassKey), shippingDecision?.taxClassKey].filter(
        (key): key is string => typeof key === "string" && key.length > 0,
      ),
    ),
  ];

  // --- where the customer is (#1324) ------------------------------------------
  // The billing country is the one the caller declares; failing that, an
  // address sent with a basket that ships nothing is the customer's own, and
  // says the same thing. An address goods are delivered to is evidence too,
  // of its own kind: one item, however many supplies read it.
  const ownAddress = !destination && isValidAddress(selection.address) ? selection.address : null;
  const billingCountry =
    countryOf(input.customerLocation?.billingCountry) ?? countryOf(ownAddress?.countryCode);
  const billing: TaxAddress | null = billingCountry
    ? ownAddress && countryOf(ownAddress.countryCode) === billingCountry
      ? {
          countryCode: billingCountry,
          ...(ownAddress.province ? { regionCode: ownAddress.province } : {}),
          ...(ownAddress.zip ? { postcode: ownAddress.zip } : {}),
        }
      : { countryCode: billingCountry }
    : null;
  const evidence: SupplyEvidence = {
    billingCountry,
    shippingCountry: destination?.countryCode ?? null,
    ipCountry: countryOf(input.customerLocation?.ipCountry),
  };

  const taxContext = await resolveTaxContext({
    typeKey: PRODUCT_TYPE_KEY,
    userId,
    supplyKind: DEFAULT_SUPPLY_KIND,
    shipping: destination,
    billing: billing ?? destination,
    evidence,
    classKeys,
    ...groupTaxExempt,
  });

  // ⭐ AC3 — a mixed basket is supplied in more than one place at once. A
  // handbag is supplied where it is DELIVERED; a downloadable guide or a service
  // where the CUSTOMER is (D29.5). All are correct, all are in one order, and
  // the difference is decided by T29.8 rather than by anything here — this only
  // asks the question once per supply the basket holds, with that supply.
  //
  // Every supply but goods is asked (#1301). Only DIGITAL once was, so a
  // SERVICE line shared the goods' context: an order taxed it by the goods'
  // rule while the tax preview, asked about SERVICE, answered by the SERVICE
  // one, and the courier's fee was taxed as if the service had travelled with
  // it. Which rule a supply is taxed by is `resolvePlaceOfSupply`'s alone.
  const otherSupplies = [...new Set(kinds.map((kind) => kind.supply))].filter(
    (supply) => !suppliesGoods(supply),
  );
  const taxContexts: Partial<Record<SupplyKind, TaxContext>> = Object.fromEntries(
    await Promise.all(
      otherSupplies.map(
        async (supplyKind) =>
          [
            supplyKind,
            await resolveTaxContext({
              typeKey: PRODUCT_TYPE_KEY,
              userId,
              supplyKind,
              // Nothing is delivered: the customer's location is concluded
              // from the evidence, each item counted once. `billing` only
              // lends its region and postcode to the country they agree on.
              // With no item at all T29.8 falls back to the shop's
              // establishment, as the cart does.
              billing: billing ?? destination,
              evidence,
              classKeys,
              ...groupTaxExempt,
            }),
          ] as const,
      ),
    ),
  );

  // A free-shipping coupon means the fee is zero, not that it is taxed
  // differently — so the basis still comes from the rules.
  const money = computeOrderMoney({
    currency,
    lines: input.lines.map((line, index) => ({
      id: line.id,
      amountMinor: line.unitPriceMinor * line.quantity,
      supplyKind: kinds[index]!.supply,
      ...(line.taxClassKey === undefined ? {} : { taxClassKey: line.taxClassKey }),
    })),
    discountMinor: input.discountMinor,
    shippingMinor: shippingCents,
    taxContext,
    taxContexts,
    // A method with its own tax class taxes the fee at that class (AC8).
    ...(shippingDecision?.taxClassKey ? { shippingTaxClassKey: shippingDecision.taxClassKey } : {}),
  });

  // The workflow decides where an order starts, so a shop that renames its
  // first state does not create orders into a state that no longer exists.
  const [stateKey, workflowVersion] = await Promise.all([initialStateKey(), getWorkflowVersion()]);

  // What the order records as its own supply (#1316). An order that ships
  // something is a supply of goods with whatever else it holds listed beside
  // it; one that ships nothing is the supply its lines were taxed as, where it
  // used to be recorded as the goods it did not contain.
  const contextOf = (supply: SupplyKind): TaxContext => taxContexts[supply] ?? taxContext;
  const firstSupply = kinds[0]?.supply ?? DEFAULT_SUPPLY_KIND;
  const recorded = kinds.some((kind) => suppliesGoods(kind.supply))
    ? taxContext
    : contextOf(firstSupply);

  const rulesSnapshot = buildOrderRulesSnapshot({
    currency,
    taxContext: recorded,
    supplies: (money.supplies ?? []).map((supply) => ({
      supplyKind: supply.supplyKind,
      netMinor: supply.netMinor,
      taxMinor: supply.taxMinor,
      grossMinor: supply.totalMinor,
      breakdown: supply.breakdown,
      tax: contextOf(supply.supplyKind).snapshot,
    })),
    priceContext: input.priceContext,
    shippingBasis: taxContext.shippingBasis,
    workflowVersion,
    couponCodes: input.couponCodes,
    ...(input.couponVersions ? { couponVersions: input.couponVersions } : {}),
    shipping: shippingDecision,
    ...(input.discretionary ? { discretionary: input.discretionary } : {}),
  });

  return {
    money,
    lineMoney: new Map(money.lines.map((line) => [line.id, line])),
    taxContext,
    taxSnapshot: recorded.snapshot,
    taxContexts,
    shipping: {
      amountMinor: shippingCents,
      shipTo,
      deliveryType,
      method,
      methodTitle: methodTitle ?? method?.title ?? null,
      decision: shippingDecision,
      delivery: deliverySelection,
    },
    rulesSnapshot,
    stateKey,
    workflowVersion,
    requiresShipping: needsShipping,
    entries,
    saleValues,
    // 🔴 T63.5 AC 5 and AC 8 — read HERE, written onto the order, and never
    // read again. What it means is declared on `Order.priorityHandling`: the
    // fulfilment queue may order by it, and nothing else. Recorded at
    // composition because the order was PLACED under the benefit, and a
    // membership that lapses next week does not un-place it — the mirror image
    // of free shipping, which is re-read on every quote precisely because it
    // has not been committed to anything yet.
    priorityHandling: userId
      ? (await resolveEntitlements(userId)).keys.has("fulfilment.priority_handling")
      : false,
  };
}
