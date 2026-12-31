import type { PictureDto } from "../../models/media/media-view.js";
import { assertMembershipsPurchasable } from "../membership/purchasable.service.js";
import {
  countedRoomForCart,
  releaseCartHolds,
} from "../../repositories/cart/reservation.repository.js";
import {
  addCartLine,
  findCartById,
  findProductEntriesByIds,
  findProductEntriesByIdsInOrganization,
  mergeGuestIntoUser,
  removeCartCoupons,
  removeCartLine,
  removeCartLineById,
  restoreSavedCartLine,
  saveCartLineForLater,
  setCartLineQuantity,
  updateCartFlags,
  updateCartLinePrice,
  type CartWithLines,
} from "../../repositories/cart/cart.repository.js";
import {
  findUnitsForLines,
  unitForAdd,
} from "../../repositories/catalog/product-unit.repository.js";
import { assertMoneyFits } from "../../lib/money/amount-ceiling.js";
import { computeCartMoney, type CartMoney } from "./cart-money.js";
import {
  offeredGiftPackaging,
  resolveGiftPackaging,
  type OfferedGiftPackaging,
} from "./gift-packaging.service.js";
import {
  findCartGiftPackagingChoice,
  setCartGiftPackagingChoice,
} from "../../repositories/cart/gift-packaging.repository.js";
import {
  readProduct,
  resolveActiveLines,
  type CartPriceChange,
  type CartRemovedNotice,
  type ResolvedCartLine,
} from "./cart-lines.js";
import { resolveCartDiscounts, type DropReason } from "../coupon/coupon-cart.service.js";
import { resolveTaxContext, type TaxContext } from "../commerce/tax/tax-context.service.js";
import type { PriceContext } from "../catalog/price-resolver.js";
import { loadOneEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField } from "../../i18n/translatable.js";
import {
  resolveSaleWindow,
  saleWindowForEntry,
  saleWindowToday,
  type SaleWindowUnit,
} from "../inventory/sale-window.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import { buildPriceContext, resolvePricesFor } from "../catalog/price.service.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { basketRequiresShipping, requiresReservation } from "../catalog/product-kind.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { CART_LINE_VALIDATE } from "../../modules/commerce/public/filter-points.js";
import { loadOrderWorkflow } from "../order/workflow/workflow.service.js";
import { applyValueFilters } from "../value-filters/registry.js";

async function reload(cartId: string): Promise<CartWithLines> {
  const cart = await findCartById(cartId);
  if (!cart) throw new NotFoundError({ messageKey: "cart.not_found" });
  return cart;
}

/**
 * Adds a line to the cart. The piece must be a published product that's
 * `in_stock`. `quantity` is 1 unless the unit is COUNTED, where it may be as many
 * as are free (#246). Adding a piece that isn't available → 409; adding one
 * already in the cart → 409 carrying its `lineKey`, so the client can change
 * the quantity instead; an unknown/removed product → 404.
 * Adding does NOT reserve — two carts may hold the same in-stock piece; the
 * first to `POST /cart/reserve` wins.
 *
 * `storefront` is the shop the request named (#1106). A shop sells its own
 * products, so another organisation's id answers 404 — the answer a shop's
 * catalogue already gives for it. Without a key the whole instance is on
 * sale, as it was before storefronts.
 */
export async function addLineToCart(
  cart: CartWithLines,
  productEntryId: string,
  storefront: string | null = null,
  /** The variant being added (M79 T79.5); required when the product is sold by variant. */
  productUnitId: string | null = null,
  /** How many (#246). */
  quantity = 1,
): Promise<CartWithLines> {
  const [row] = storefront
    ? await findProductEntriesByIdsInOrganization([productEntryId], storefront)
    : await findProductEntriesByIds([productEntryId]);
  if (!row || row.deletedAt || row.status !== "PUBLISHED") {
    throw new NotFoundError({ messageKey: "cart.product_not_found" });
  }
  // Availability is a STOCK question, and only a stock-holding kind has to
  // answer it (M29 T29.15 AC7): a file is not "in stock", it simply exists, and
  // demanding the field would make every digital product unbuyable.
  const { availability: productAvailability, kind } = readProduct(row);
  // Which unit. Asked only once the product itself was found published in this
  // storefront, so a unit is refused exactly where its product would be.
  const chosen = await unitForAdd(row.id, productUnitId);
  if (!chosen.ok) {
    if (chosen.reason === "required") {
      throw new ValidationError(
        { productUnitId: "cart.variant_required" },
        { messageKey: "cart.variant_required" },
      );
    }
    throw new NotFoundError({ messageKey: "cart.product_not_found" });
  }
  const variant = chosen.unit && !chosen.unit.isImplicit ? chosen.unit : null;
  // A size is in stock or not on its own; the product's word is the best of them.
  const availability = variant?.availability ?? productAvailability;
  if (requiresReservation(kind) && availability !== "in_stock")
    throw new ConflictError({ messageKey: "cart.piece_no_longer_available" });
  assertWithinOrderCap(chosen.unit, quantity);
  await assertQuantityAllowed(chosen.unit?.id ?? null, cart.id, quantity);

  // The sale window (M55 T55.8). Unlike availability this applies to EVERY
  // kind: a season is about selling, not about stock, and a downloadable guide
  // sold only in December is exactly the case the feature is for.
  await assertOnSale(productEntryId, variant);
  // A membership that cannot be sold to this buyer is refused here, where they
  // can still choose another, and not after they have paid (F-153, F-161).
  await assertMembershipsPurchasable({
    userId: cart.userId,
    lines: [productEntryId, ...cart.lines.map((l) => l.productEntryId)].map((id) => ({
      productEntryId: id,
    })),
  });

  // The price comes through the M29 T29.9 seam, so an authored per-currency
  // price beats the raw field and a type that does not sell cannot be bought.
  const priceCtx = await buildPriceContext({
    typeKey: PRODUCT_TYPE_KEY,
    // A wholesale buyer's cart is priced from their list, not the shelf price.
    userId: cart.userId,
  });
  if (!priceCtx.pricingEnabled) {
    throw new ValidationError(
      { productEntryId: "cart.pricing_disabled" },
      { messageKey: "cart.pricing_disabled" },
    );
  }
  const existingRows = await findProductEntriesByIds(cart.lines.map((l) => l.productEntryId));
  const ADDED = "added";
  const prices = await resolvePricesFor(
    [
      // The line being added, at its variant's own price where it has one.
      {
        id: row.id,
        data: (row.data ?? {}) as Record<string, unknown>,
        key: ADDED,
        ...(variant ? { productUnitId: variant.id } : {}),
      },
      ...existingRows.map((r) => ({
        id: r.id,
        data: (r.data ?? {}) as Record<string, unknown>,
      })),
    ],
    priceCtx,
  );
  const price = prices.get(ADDED);
  if (!price) throw new ConflictError({ messageKey: "cart.piece_unavailable_now" });

  // One cart, one transaction currency. Two pieces priced in different
  // currencies cannot be summed, so the mix is refused at the door rather than
  // discovered by a total that means nothing.
  const currencies = new Set(
    [...cart.lines.map((line) => prices.get(line.productEntryId)), price]
      .filter((p) => p !== undefined)
      .map((p) => p.transactionCurrency.code),
  );
  if (currencies.size > 1) {
    throw new ValidationError(
      { productEntryId: "cart.currency_mismatch" },
      { messageKey: "cart.currency_mismatch", params: { currencies: [...currencies].join(", ") } },
    );
  }

  // The cart's total must fit the order's columns (B2): a line that would push
  // it past them is refused here, where the shopper can still take another
  // piece, and not at checkout.
  assertMoneyFits(
    cart.lines.reduce(
      (sum, line) => sum + (prices.get(line.productEntryId)?.amountMinor ?? 0) * line.quantity,
      0,
    ) +
      price.amountMinor * quantity,
    "productEntryId",
  );

  // What the modules add to the checks above (M76 T76.4, `commerce.cartLine.validate`).
  // The first refusal answers, in its own words, and the line is not added.
  const [refusal] = applyValueFilters(CART_LINE_VALIDATE, [], {
    productEntryId,
    kind,
    price: { amountMinor: price.amountMinor, currency: price.currency.code },
    cartProductEntryIds: cart.lines.map((line) => line.productEntryId),
    signedIn: cart.userId !== null,
    storefront,
  });
  if (refusal) {
    throw new ValidationError(
      { productEntryId: refusal.messageKey },
      {
        messageKey: refusal.messageKey,
        ...(refusal.params ? { params: { ...refusal.params } } : {}),
      },
    );
  }

  // The unit saved for later comes back into the basket rather than being
  // refused as already there: the person is asking for it, and every check
  // above has just passed for it. A product without variants matches by product.
  const savedTwin = cart.savedLines?.find(
    (line) =>
      line.productEntryId === productEntryId &&
      (line.productUnitId === null || !chosen.unit || line.productUnitId === chosen.unit.id),
  );
  if (savedTwin) {
    if (!(await restoreSavedCartLine(cart.id, savedTwin.id, price.amountMinor, quantity))) {
      throw new NotFoundError({ messageKey: "cart.line_not_found" });
    }
    return reload(cart.id);
  }

  try {
    await addCartLine(cart.id, productEntryId, price.amountMinor, chosen.unit?.id, quantity);
  } catch (error) {
    if (isUniqueViolation(error))
      throw new ConflictError({
        messageKey: "cart.piece_already_in_cart",
        // The line's key, the same one the cart answers with, so a second tap
        // can become `PATCH /cart/lines/{lineKey}` without reading the cart.
        details: { lineKey: variant?.id ?? productEntryId },
      });
    throw error;
  }
  return reload(cart.id);
}

/**
 * Refuses more of a unit than one order may take (`ProductUnit.maxPerOrder`).
 * Asked before the stock question, and answered with the cap, which is the
 * shop's rule and on the product's page; how many are free is never said.
 */
export function assertWithinOrderCap(
  unit: { maxPerOrder: number | null } | null | undefined,
  quantity: number,
  field = "quantity",
): void {
  const max = unit?.maxPerOrder ?? null;
  if (max !== null && quantity > max) {
    throw new ValidationError(
      { [field]: "cart.max_per_order" },
      { messageKey: "cart.max_per_order", params: { max } },
    );
  }
}

/**
 * Refuses a quantity the unit cannot give this cart (#246).
 *
 * One is always a question for the availability check, not this one. More than
 * one needs a COUNTED unit with that many free of other baskets' and orders'
 * holds: a single piece is one or nothing, whatever kind it is. The answer is
 * the same key either way and carries no number, because how much stock a shop
 * has is not the customer's to read (an open decision, not settled here).
 */
async function assertQuantityAllowed(
  unitId: string | null,
  cartId: string,
  quantity: number,
): Promise<void> {
  if (quantity === 1) return;
  const room = unitId ? await countedRoomForCart(unitId, cartId) : null;
  if (room === null || quantity > room) {
    throw new ConflictError({ messageKey: "cart.quantity_unavailable" });
  }
}

/**
 * Sets one line's quantity (#246), the line named by the `lineKey` the cart
 * answers with. `0` removes it, as the delete does.
 *
 * A changed quantity releases the line's own hold, if `POST /cart/reserve`
 * placed one: the hold was for the old number, and checkout holds the new one
 * all-or-nothing. Leaving it would keep stock off the shelf for a count the
 * customer no longer wants.
 */
export async function setLineQuantity(
  cart: CartWithLines,
  lineKey: string,
  quantity: number,
): Promise<CartWithLines> {
  const units = await findUnitsForLines(
    cart.lines.map((line) => line.productUnitId).filter((id): id is string => id !== null),
  );
  const variantOf = (line: CartWithLines["lines"][number]) => {
    const unit = line.productUnitId ? units.get(line.productUnitId) : undefined;
    return unit && !unit.isImplicit ? unit : null;
  };
  const line = cart.lines.find(
    (candidate) => (variantOf(candidate)?.id ?? candidate.productEntryId) === lineKey,
  );
  if (!line) throw new NotFoundError({ messageKey: "cart.line_not_found" });
  const variant = variantOf(line);

  if (quantity === 0) return removeLineFromCart(cart, line.productEntryId, variant?.id ?? null);
  if (quantity === line.quantity) return cart;

  assertWithinOrderCap(line.productUnitId ? units.get(line.productUnitId) : null, quantity);
  await assertQuantityAllowed(line.productUnitId, cart.id, quantity);
  assertMoneyFits(
    cart.lines.reduce(
      (sum, other) =>
        sum + other.unitPriceCents * (other.id === line.id ? quantity : other.quantity),
      0,
    ),
    "quantity",
  );
  if (!(await setCartLineQuantity(cart.id, line.id, quantity))) {
    throw new NotFoundError({ messageKey: "cart.line_not_found" });
  }
  await releaseCartHolds(cart.id, line.productEntryId, variant?.id ?? null);
  return reload(cart.id);
}

/**
 * Swaps a line to another unit of the same product: the size M becomes an L
 * without the shopper taking the M out and finding the L again.
 *
 * The new unit goes through every check `POST /cart/lines` makes (published,
 * in this storefront, a unit of this product, in stock, the quantity it can
 * give, on sale, membership, price, currency, the money ceiling, the modules'
 * refusals), judged against the cart without the line it replaces. Only once
 * the new line is written is the old one taken out and its hold, if
 * `POST /cart/reserve` placed one, released: a refused swap leaves the cart and
 * its hold as they were. The new unit is not held; checkout holds it, as it
 * holds any line. A unit the cart already has a line for is 409
 * `cart.piece_already_in_cart` with that line's key, as an add of it is.
 */
export async function swapLineUnit(
  cart: CartWithLines,
  lineKey: string,
  productUnitId: string,
  storefront: string | null,
  quantity?: number,
): Promise<CartWithLines> {
  const { line } = await lineByKey(cart, lineKey);
  if (line.productUnitId === productUnitId) {
    return quantity === undefined ? cart : setLineQuantity(cart, lineKey, quantity);
  }
  if (quantity === 0) return setLineQuantity(cart, lineKey, 0);
  const rest = { ...cart, lines: cart.lines.filter((other) => other.id !== line.id) };
  await addLineToCart(
    rest,
    line.productEntryId,
    storefront,
    productUnitId,
    quantity ?? line.quantity,
  );
  await removeCartLineById(cart.id, line.id);
  await releaseCartHolds(cart.id, line.productEntryId, line.productUnitId);
  return reload(cart.id);
}

/** The line a `lineKey` names: its variant's id, else its product's. */
async function lineByKey(
  cart: CartWithLines,
  lineKey: string,
  /** Where to look: the basket, unless the caller names the saved lines too. */
  among: CartWithLines["lines"] = cart.lines,
): Promise<{ line: CartWithLines["lines"][number]; variantId: string | null }> {
  const units = await findUnitsForLines(
    among.map((line) => line.productUnitId).filter((id): id is string => id !== null),
  );
  const variantIdOf = (candidate: CartWithLines["lines"][number]) => {
    const unit = candidate.productUnitId ? units.get(candidate.productUnitId) : undefined;
    return unit && !unit.isImplicit ? unit.id : null;
  };
  const line = among.find(
    (candidate) => (variantIdOf(candidate) ?? candidate.productEntryId) === lineKey,
  );
  if (!line) throw new NotFoundError({ messageKey: "cart.line_not_found" });
  return { line, variantId: variantIdOf(line) };
}

/**
 * Saves a basket line for later, or brings a saved one back.
 *
 * A saved line is still the person's, out of the basket: in no money, no hold
 * and no checkout, so saving one releases the hold `POST /cart/reserve` placed
 * for it. Bringing it back goes through every check `POST /cart/lines` makes,
 * at today's price, so a piece sold, unpublished or out of season while it sat
 * saved is refused as an add of it would be, and the line stays saved. Asking
 * for what the line already is answers the cart unchanged.
 */
export async function setLineSaved(
  cart: CartWithLines,
  lineKey: string,
  saved: boolean,
  storefront: string | null,
): Promise<CartWithLines> {
  const { line, variantId } = await lineByKey(cart, lineKey, [
    ...cart.lines,
    ...(cart.savedLines ?? []),
  ]);
  if (line.saved === saved) return cart;
  if (!saved) {
    return addLineToCart(cart, line.productEntryId, storefront, variantId, line.quantity);
  }
  if (!(await saveCartLineForLater(cart.id, line.id))) {
    throw new NotFoundError({ messageKey: "cart.line_not_found" });
  }
  await releaseCartHolds(cart.id, line.productEntryId, variantId);
  return reload(cart.id);
}

/**
 * Refuse a purchase outside the product's sale window (M55 T55.8 AC1, AC2).
 *
 * The two refusals carry different keys and each names its own DATE, because
 * "back on the 1st of June" and "the season ended on the 31st of August" are
 * different things to tell a customer — and because two rules that refuse the
 * same input for different reasons have to be distinguishable, or no test can
 * say which one fired.
 *
 * Shared by the two doors that take a single piece, so the cart and the
 * reservation cannot come to disagree about what is on sale.
 */
export async function assertOnSale(
  productEntryId: string,
  /** The variant chosen, asked about its own dates and not the product's best (#266). */
  variant: SaleWindowUnit | null = null,
): Promise<void> {
  const window = variant
    ? resolveSaleWindow([variant], await saleWindowToday())
    : await saleWindowForEntry(productEntryId);
  if (window.open) return;
  throw new ConflictError({
    messageKey: window.reason === "not_yet" ? "cart.sale_not_started" : "cart.sale_ended",
    params: { date: window.on },
  });
}

/** Removes a line; the cart stays (empty is fine, never auto-deleted). */
export async function removeLineFromCart(
  cart: CartWithLines,
  productEntryId: string,
  /** One variant's line (M79 T79.5); left out, every line of the product. */
  productUnitId: string | null = null,
): Promise<CartWithLines> {
  await removeCartLine(cart.id, productEntryId, productUnitId);
  // The basket's own hold goes with the line (F-128). Left behind, it kept the
  // piece off the shelf until it expired, from the person who held it as well.
  await releaseCartHolds(cart.id, productEntryId, productUnitId);
  return reload(cart.id);
}

/**
 * What a basket asks of gift packaging.
 *
 * `giftPackagingKey` names an option, which must be offered in the basket's
 * currency (422 `cart.gift_packaging_unavailable` otherwise); `null` clears the
 * packaging. When it is sent it decides, and `giftPackaging` is not read.
 * `giftPackaging` alone works as it always did: `true` takes the shop's default
 * option, or none where there is none, and `false` clears any choice.
 */
export async function setCartGift(
  cart: CartWithLines,
  /** The fields of `POST /cart/gift`, or a bare flag as callers set it before keys existed. */
  choice: boolean | { giftPackaging?: boolean; giftPackagingKey?: string | null },
): Promise<CartWithLines> {
  const input = typeof choice === "boolean" ? { giftPackaging: choice } : choice;
  if (input.giftPackagingKey === null) {
    await setCartGiftPackagingChoice(cart.id, null);
    return updateCartFlags(cart.id, { giftPackaging: false });
  }
  if (input.giftPackagingKey !== undefined) {
    const key = input.giftPackagingKey.trim().toLowerCase();
    const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: cart.userId });
    const offered = await offeredGiftPackaging(cart.organizationId, priceCtx.currency.code, "en");
    const option = offered.find((candidate) => candidate.key === key);
    if (!option) {
      throw new ValidationError(
        { giftPackagingKey: "cart.gift_packaging_unavailable" },
        { messageKey: "cart.gift_packaging_unavailable" },
      );
    }
    await setCartGiftPackagingChoice(cart.id, option.optionId);
    return updateCartFlags(cart.id, { giftPackaging: true });
  }
  if (input.giftPackaging === undefined) return cart;
  if (!input.giftPackaging) await setCartGiftPackagingChoice(cart.id, null);
  return updateCartFlags(cart.id, { giftPackaging: input.giftPackaging });
}

export function setCartNote(cart: CartWithLines, note: string | null): Promise<CartWithLines> {
  return updateCartFlags(cart.id, { note });
}

/**
 * Merges a guest bag into the user's on login (lines deduped, holds carried),
 * and the guest's unpaid orders of it with it (#277): those whose state is of
 * the workflow's PENDING category.
 */
export async function mergeCartsOnLogin(
  guestToken: string,
  userId: string,
  organizationId: string,
): Promise<CartWithLines> {
  const pending = (await loadOrderWorkflow()).states
    .filter((state) => state.category === "PENDING")
    .map((state) => state.key);
  return mergeGuestIntoUser(guestToken, userId, organizationId, pending);
}

// --- read model ------------------------------------------------------------

export interface CartCouponSummary {
  code: string;
  /** Localized coupon description for the request locale (null when unset). */
  description: string | null;
  discountMinor: number;
  freeShipping: boolean;
  /** The rulebook version this discount was decided under (M55 T55.4b). */
  rulebookVersionId: string | null;
  /** `frozen` when it was recorded at application, `fallback` when resolved live. */
  rulesBasis: "frozen" | "fallback" | "unfrozen";
}

/** A code that stopped applying on this read, with the code that lost it. */
export interface CartCouponDropped extends DropReason {
  code: string | null;
}

export interface CartView {
  id: string;
  giftPackaging: boolean;
  /**
   * The packaging the basket is offered: active options priced in its
   * currency, lowest position first. Empty where the shop has none.
   */
  giftPackagingOptions: {
    key: string;
    name: string;
    image: PictureDto | null;
    priceMinor: number;
  }[];
  /** The packaging it gets, and pays for in `money.chargesMinor`; null for none, or a free one. */
  giftPackagingOption: { key: string; name: string; priceMinor: number } | null;
  /** The chosen packaging stopped being offered on this read, and was taken off. */
  giftPackagingDropped: { reasonKey: string } | null;
  /** The chosen option as checkout needs it; never serialized. */
  giftPackagingCharge: OfferedGiftPackaging | null;
  note: string | null;
  lines: ResolvedCartLine[];
  /**
   * The lines saved for later, at today's price, in no total. One whose piece
   * is gone, sold or out of season is left out until it is back; it is not
   * deleted, since it was set aside on purpose.
   */
  saved: ResolvedCartLine[];
  removed: CartRemovedNotice[];
  /** Lines whose price moved since they were added (campaign, price list). */
  repriced: CartPriceChange[];
  /** Every code in force, in application order, each with what IT took off. */
  coupons: CartCouponSummary[];
  /**
   * Codes that became ineligible and were dropped on this read. Each carries
   * the i18n key (+ params); the controller localizes it to a `reason` string
   * in the request locale before it reaches the wire (M27 T27.8).
   */
  couponsDropped: CartCouponDropped[];
  money: CartMoney;
  /**
   * Whether anything in the basket has to be SENT somewhere (M29 T29.15).
   * `false` for an all-digital or all-service basket, which is what lets
   * checkout stop asking for an address and a courier (AC1). An EMPTY basket is
   * `false` too — there is nothing to ship.
   */
  requiresShipping: boolean;
  /**
   * The contexts the money was computed from, for the ONE caller that needs
   * them: checkout, which freezes them onto the order (M29 T29.14). Never
   * serialized — the response schema does not declare it, so Fastify strips it
   * — and never accepted from a client.
   */
  contexts: { price: PriceContext; tax: TaxContext };
}

/**
 * Resolves a cart into a view with money (M29 T29.12).
 *
 * Everything the numbers depend on is resolved ONCE here and passed down: the
 * price context (currency, price list, campaigns) and the tax context (place of
 * supply, treatment, rates). That is what keeps the read O(1) in the number of
 * lines — a three-piece cart costs the same queries as a one-piece cart.
 *
 * The read is self-healing in three ways: sold/removed lines are pruned and
 * reported, prices are re-resolved (a line whose price moved is reported in
 * `repriced` and its snapshot updated), and every attached code is
 * **re-validated** — one that is gone or no longer eligible is detached and
 * reported in `couponsDropped`.
 */
export async function buildCartView(
  cart: CartWithLines,
  locale = "en",
  /**
   * The basket, already resolved by the caller (#1145).
   *
   * `POST /cart/reserve` has to resolve it to know which pieces hold stock,
   * and then this ran the same two reads again — the price context and the
   * line resolution — so a reserve cost the cart read twice: 32 queries
   * against `GET /cart/`'s 15. Passed in, not re-derived. Everything this
   * function does WITH the resolution — pruning a stale line, following a
   * repriced one, the coupons — still happens here, because a reserve must
   * answer the same view as a read.
   */
  resolved?: { priceCtx: PriceContext; lines: Awaited<ReturnType<typeof resolveActiveLines>> },
): Promise<CartView> {
  const priceCtx =
    resolved?.priceCtx ??
    (await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: cart.userId }));
  const { lines, removed, staleLines, repriced } =
    resolved?.lines ?? (await resolveActiveLines(cart, priceCtx));
  for (const stale of staleLines) {
    await removeCartLine(cart.id, stale.productEntryId, stale.productUnitId);
  }
  // Follow the live price, or the same change would be reported again forever.
  for (const change of repriced) {
    await updateCartLinePrice(
      cart.id,
      change.productEntryId,
      change.toMinor,
      change.productUnitId ?? null,
    );
  }

  const { applied, dropped, discountMinor } = await resolveCartDiscounts(
    cart,
    lines,
    priceCtx.currency,
  );
  for (const drop of dropped) await removeCartCoupons(cart.id, drop.couponId);

  // Localize each customer-facing description (fallback default→base); the code
  // and all money are canonical and never translated (T28.8 / D3).
  const defaultLocale = applied.some((c) => c.description) ? await getDefaultLocale() : locale;
  const coupons: CartCouponSummary[] = await Promise.all(
    applied.map(async (couponApplied) => {
      let description = couponApplied.description;
      if (description) {
        const tr = await loadOneEntityTranslations("coupon", couponApplied.couponId);
        description = resolveField(description, tr, "description", locale, defaultLocale);
      }
      return {
        code: couponApplied.couponCode,
        description,
        discountMinor: couponApplied.discountMinor,
        freeShipping: couponApplied.freeShipping,
        rulebookVersionId: couponApplied.rulebookVersionId,
        rulesBasis: couponApplied.rulesBasis,
      };
    }),
  );

  // The tax context is the shop's answer to "what is taxable, where, and at
  // what rate" — resolved once for the whole basket (T29.8). The cart knows no
  // address, so place of supply falls back to the shop's own establishment;
  // checkout re-resolves it against the real destination (T29.14).
  const taxContext = await resolveTaxContext({
    typeKey: PRODUCT_TYPE_KEY,
    userId: cart.userId,
    ...(priceCtx.group ? { groupTaxExempt: priceCtx.group.taxExempt } : {}),
    at: priceCtx.at,
  });

  // Gift packaging: what this basket is offered, and what it gets. A choice no
  // longer offered (switched off, its price in this currency gone) is taken
  // off and told, as a dropped code is; the basket then wants none, rather than
  // being wrapped in another box at another price.
  const offered = await offeredGiftPackaging(cart.organizationId, priceCtx.currency.code, locale);
  // A cart loaded without its choice (a caller's own read) has it read here;
  // one loaded with it pays nothing more.
  const chosenId = cart.giftPackagingChoice
    ? (cart.giftPackagingChoice[0]?.optionId ?? null)
    : cart.giftPackaging
      ? await findCartGiftPackagingChoice(cart.id)
      : null;
  const packaging = resolveGiftPackaging(cart.giftPackaging, chosenId, offered);
  if (packaging.dropped) {
    await setCartGiftPackagingChoice(cart.id, null);
    await updateCartFlags(cart.id, { giftPackaging: false });
  }
  const giftPackaging = packaging.dropped ? false : cart.giftPackaging;
  const charge = packaging.option;

  // The saved lines, resolved as the basket's are but only shown: nothing here
  // prunes them, re-prices their snapshot or counts them. No saved lines, no read.
  const savedLines = cart.savedLines ?? [];
  const saved =
    savedLines.length > 0
      ? (await resolveActiveLines({ ...cart, lines: savedLines }, priceCtx)).lines
      : [];

  const money = computeCartMoney({
    currency: priceCtx.currency,
    lines: lines.map((line) => ({ id: line.lineKey, amountMinor: line.lineTotalMinor })),
    // Taxed on the goods' basis; a code's discount is the lines', not the box's.
    charges:
      charge && charge.priceMinor > 0
        ? [{ id: "gift_packaging", kind: "gift_packaging", amountMinor: charge.priceMinor }]
        : [],
    discounts: discountMinor > 0 ? [{ amountMinor: discountMinor }] : [],
    taxContext,
    giftPackaging,
  });

  return {
    id: cart.id,
    giftPackaging,
    giftPackagingOptions: offered.map(({ key, name, image, priceMinor }) => ({
      key,
      name,
      image,
      priceMinor,
    })),
    giftPackagingOption: charge
      ? { key: charge.key, name: charge.name, priceMinor: charge.priceMinor }
      : null,
    giftPackagingDropped: packaging.dropped
      ? { reasonKey: "cart.gift_packaging_unavailable" }
      : null,
    giftPackagingCharge: charge,
    note: cart.note,
    lines,
    saved,
    removed,
    repriced,
    requiresShipping: basketRequiresShipping(lines.map((line) => line.lineKind)),
    contexts: { price: priceCtx, tax: taxContext },
    coupons,
    couponsDropped: dropped.map((drop) => ({
      code: drop.couponCode,
      reasonKey: drop.reasonKey,
      ...(drop.reasonParams ? { reasonParams: drop.reasonParams } : {}),
    })),
    money,
  };
}
