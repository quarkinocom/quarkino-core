import { assertMembershipsPurchasable } from "../membership/purchasable.service.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  findProductEntriesByIds,
  type CartWithLines,
  findCartWalletHoldKey,
  noteCartWalletHoldKey,
} from "../../repositories/cart/cart.repository.js";
import { findUnitsForLines } from "../../repositories/catalog/product-unit.repository.js";
import {
  appendOrderEvent,
  createOrder,
  type OrderWithDetail,
  cartOrderedMeanwhile,
} from "../../repositories/order/order.repository.js";
import {
  holdCartForCheckout,
  listCartHolds,
  transferHoldToOrder,
} from "../../repositories/cart/reservation.repository.js";
import { buildCartView, type CartView } from "../cart/cart.service.js";
import {
  GIFT_PACKAGING_LINE_ID,
  GIFT_PACKAGING_LINE_KIND,
  GIFT_PACKAGING_ORIGIN,
  GIFT_PACKAGING_STORED_KIND,
} from "../cart/gift-packaging.service.js";

/**
 * Whether the basket chose a gift packaging option. A free one too: the order
 * holds it as a line at 0, so the shop can tell which wrapping to use.
 */
function packagingChosen(view: CartView): boolean {
  return view.giftPackagingCharge != null;
}
import { hashOpaqueToken } from "../../utils/crypto.js";
import { claimCouponRedemption } from "../coupon/redemption.service.js";
import { bookSlotAtomic } from "../../repositories/shipping/slot.repository.js";
import {
  getCheckoutConfig,
  resolveCheckoutTermsDocumentKey,
} from "../commerce/commerce-settings.js";
import { currentVersionOf, recordAcceptanceIn } from "../documents/terms.service.js";
import { getReservationConfig, resolveGuestContact } from "../commerce/commerce-settings.js";
import { checkoutContact, notifyOrderPlaced, type OrderContact } from "../order/order-contact.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import {
  composeOrder,
  type AddressSnapshot,
  type OrderComposition,
} from "../order/order-composition.js";
import { checkedAddressExtras } from "../account/address-extras.js";
import { assertPlaceNamed, fillFromPlace } from "../geo/address-division.js";
import { isFeatureEnabled } from "../features/feature-flags.service.js";
import { WALLET_ENTRY_REASON, walletApi } from "../../modules/wallet/public/index.js";
import { findOrderById } from "../../repositories/order/order.repository.js";
import { resolveCheckoutWallet, WALLET_FEATURE } from "../../modules/wallet/public/index.js";
import { settleOrderWithNothingToPay } from "../order/order-payment-settlement.service.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  ValidationError,
} from "../../utils/app-error.js";
import { cancelRemindersFor } from "../notifications/reminders/scheduler.js";
import { isBuyersOrder, supersedeUnpaidOrders, SUPERSEDED_REASON } from "./supersede.js";
import { prisma } from "../../database/prisma.js";
import { plansOnOrder } from "../membership/subscription.service.js";
import { amountForReader } from "../currency/format-amount.js";

/**
 * The address snapshot and the required-field check moved to the composition
 * pipeline with the rules that use them (M39 T39.1a); they are re-exported here
 * because they are part of the checkout body's published shape.
 */
export type { AddressSnapshot };
export { missingRequiredCustomerFields } from "../order/order-composition.js";

export interface CheckoutBody {
  /**
   * Optional since M29 T29.15: a basket with nothing to send — all files, all
   * services — has no courier to choose. It stays REQUIRED the moment one
   * physical line is present, and is validated server-side either way.
   */
  shippingMethodId?: string;
  /** Which of the method's offers, by the offer's `methodKey` (F-140). */
  shippingMethodKey?: string;
  address?: AddressSnapshot;
  /** The country the customer is billed in (#1324). */
  billingCountry?: string;
  email?: string;
  /** A guest's phone, where the shop takes one (`checkout_guest_contact`, #68). */
  phone?: string;
  deliveryRequest?: string;
  consentAccepted: boolean;
  /** The delivery slot the customer picked (T29.22), when the method books one. */
  deliverySlotId?: string;
  /** The delivery date, ISO `yyyy-mm-dd`, paired with the slot. */
  deliveryDate?: string;
  /** Answers to the method's per-method M9 form, keyed by field key (T29.22). */
  deliveryFormAnswers?: Record<string, unknown>;
  /**
   * The total the customer actually saw and agreed to, in minor units. When it
   * no longer matches what the rules produce — a campaign ended, a rate
   * changed, the destination moved the order into another tax zone — the order
   * is refused so the customer can re-confirm. A silent price change after the
   * customer clicked "pay" is the thing this exists to prevent (M29 T29.14 AC7).
   */
  expectedTotalMinor?: number;
  /**
   * Pay with store credit (M29 T29.17c). When the wallet feature is on, the
   * shop allows it, and the customer holds a wallet in the order currency, as
   * much of the total as the balance covers is applied — the card is charged
   * only for the remainder, and a fully covered order is settled with no card
   * step at all. Ignored entirely when the feature is off (AC9).
   */
  useWallet?: boolean;
  /** A specific wallet to pay from; defaults to the customer's default wallet. */
  walletId?: string;
}

/**
 * The key a cart's wallet hold is placed under.
 *
 * It is the cart's, so a checkout that is retried, or sent twice, is handed the
 * hold it already placed. But a hold is released when the order could not be
 * created (a full delivery slot, a numbering exhaustion), and the customer then
 * checks out again: handed back that released hold, the order was created
 * holding nothing and could never be paid.
 *
 * So the key follows the attempts. While the hold under it is active, or there
 * is none, it is the key: an active hold may be a request that is still
 * running, and is never released from here. Past a hold that was resolved, the
 * next key is derived from that hold, so two retries racing derive the same
 * one and still place one hold between them.
 *
 * A customer's cart is one row for every purchase, so the chain grows with each.
 * The cart notes the last key found, and the next search starts there: past the
 * one hold resolved since. The note is only where to start. The chain links
 * forward alone, so a search from any key of it ends at the same place: a cart
 * with no note yet, or one an earlier release moved on without noting it, is
 * walked to the end once, and two requests noting at one moment do no harm.
 */
async function cartHoldKey(cartId: string): Promise<string> {
  const noted = await findCartWalletHoldKey(cartId);
  let key = noted ?? `wallet-hold:cart:${cartId}`;
  for (;;) {
    const prior = await walletApi.findHold(key);
    if (!prior || prior.status === "ACTIVE") break;
    key = `wallet-hold:cart:${cartId}:after:${prior.id}`;
  }
  // Before the hold is placed: a failure here leaves nothing set aside.
  if (key !== noted) await noteCartWalletHoldKey(cartId, key);
  return key;
}

/**
 * Turns a held cart into a PENDING_PAYMENT order with every figure snapshotted.
 *
 * Since M39 T39.1a this is an **adapter**, not a pricing engine: it resolves the
 * things only a cart checkout knows about — the guest cookie, consent, the
 * email, the cart's own view and coupons, the total the customer re-confirmed —
 * and hands the rest to {@link composeOrder}, which the order desk calls too.
 * There is no tax, shipping or money arithmetic left in this file, which is what
 * stops the two creation paths drifting apart.
 *
 * Money is recomputed server-side (never trusted from the client); the coupon is
 * re-validated (via buildCartView); the pieces are held all-or-nothing; consent
 * is required and its version recorded. The cart is left intact until payment.
 */
export async function createOrderFromCart(
  cart: CartWithLines,
  body: CheckoutBody,
  userId: string | null,
  /**
   * The language the order is being placed in (M39 T39.1h), from the request's
   * own negotiation. A PARAMETER rather than a body field, deliberately: it is
   * a fact about the request, and letting a client assert it would let one
   * choose which language somebody else's receipt arrives in.
   */
  locale?: string | null,
  /**
   * The country the edge says the request came from (#1324), read by the
   * controller from the header the shop names. A parameter for the reason the
   * locale is one: a fact about the request, never a field a client fills in.
   */
  ipCountry?: string | null,
  /**
   * Where the acceptance came from (F-522): a fact about the request, like the
   * locale, and absent for an operator acting as the buyer, whose click is not
   * the buyer's own act.
   */
  acceptance?: { ipAddress?: string | null; deviceId?: string | null; personal: boolean } | null,
): Promise<OrderWithDetail> {
  const config = await getCheckoutConfig();

  if (!userId && !config.guestEnabled) {
    throw new ForbiddenError({ messageKey: "checkout.signin_required" });
  }
  if (body.consentAccepted !== true) {
    throw new BadRequestError({ messageKey: "checkout.terms_required" });
  }

  // Whom the order's notices go to (#68, #279): asked before anything is priced.
  const contact = await checkoutContact({
    userId,
    email: body.email?.trim().toLowerCase() || null,
    phone: body.phone,
    guestContact: await resolveGuestContact(),
  });

  const { view, composition, superseded, known } = await priceCheckout(
    cart,
    body,
    userId,
    ipCountry ?? null,
    { supersede: true },
  );
  const { money } = composition;
  // The order currency, needed by the wallet below.
  const currency = view.contexts.price.currency;

  // A guest's file is reached by the link in an email, and by nothing else
  // (F-133): refused before any money, not paid for and never delivered.
  if (!userId && !contact.email && view.lines.some((line) => line.lineKind.deliversDownloads)) {
    throw new ValidationError(
      { email: "checkout.email_required_for_download" },
      { messageKey: "checkout.email_required_for_download" },
    );
  }

  // AC7 — one re-resolution, then the customer re-confirms rather than being
  // charged a number they never saw.
  if (body.expectedTotalMinor !== undefined && body.expectedTotalMinor !== money.totalMinor) {
    throw new ConflictError({
      messageKey: "checkout.price_changed",
      params: {
        expected: await amountForReader(body.expectedTotalMinor, currency.code),
        actual: await amountForReader(money.totalMinor, currency.code),
      },
    });
  }
  return placePricedOrder(cart, body, userId, locale, acceptance, {
    config,
    contact,
    view,
    composition,
    superseded,
    known,
    currency,
  });
}

/** What {@link priceCheckout} hands the order it priced. */
interface PricedCheckout {
  view: CartView;
  composition: OrderComposition;
  /** The unpaid orders from this basket that gave way to this checkout (#275). */
  superseded: string[];
  /** Every order the basket had made when this checkout looked (#356). */
  known: string[];
}

/**
 * The basket priced as checkout prices it, every refusal of the order's own
 * included: the place an address must name, a membership a guest cannot hold,
 * a retired variant, a cap, an empty basket, the shipping, the tax and the
 * billing country a download needs. Shared by the order and by
 * `POST /checkout/preview`, so a preview answers exactly what the order would.
 *
 * `supersede` is the one write before the order: the earlier unpaid order from
 * this basket gives way (#275). A preview does not supersede anything, so it
 * prices the basket as it stands.
 */
export async function priceCheckout(
  cart: CartWithLines,
  body: Omit<CheckoutBody, "consentAccepted">,
  userId: string | null,
  ipCountry: string | null,
  options: { supersede: boolean },
): Promise<PricedCheckout> {
  // An address typed at checkout names its place when the shop says it must
  // (`address_division_required`), refused before any pricing. A saved
  // address's stale place never refuses an order (`fillFromPlace`); this is
  // about an address with no place at all, typed now.
  if (body.address && !body.address.divisionId) await assertPlaceNamed(body.address.countryCode);

  // A membership needs somebody to be entitled, and a guest order has no
  // account behind it (M48 T48.1c). Refused HERE rather than at settlement,
  // because the failure mode of noticing later is the worst one available:
  // money taken for access that can never be granted, and a support ticket
  // instead of a sign-in prompt.
  //
  // Read from the cart's own lines rather than the built view, so the refusal
  // costs one indexed query and lands BEFORE the pricing work — a guest who
  // cannot complete this checkout should not pay for a full cart valuation to
  // find out. In the service rather than the route, so no other composition
  // path can go around it.
  if (!userId) {
    const plans = await plansOnOrder(prisma, cart.lines);
    if (plans.length > 0) {
      throw new ForbiddenError({ messageKey: "membership.account_required" });
    }
  }

  // The memberships in it can be sold to this buyer (F-153, F-161): refused
  // before any pricing, and before any money.
  await assertMembershipsPurchasable({
    userId,
    lines: cart.lines.map((l) => ({ productEntryId: l.productEntryId, quantity: l.quantity })),
  });

  // A variant retired while it sat in the cart (M79 D79.5). Asked of the cart
  // as it is stored, before the view prunes the line: a customer who is about
  // to pay is told which line went, and is not charged for a shorter order.
  const units = await findUnitsForLines(
    cart.lines.map((line) => line.productUnitId).filter((id): id is string => id !== null),
  );
  const retired = cart.lines.find(
    (line) => line.productUnitId !== null && units.get(line.productUnitId)?.retiredAt != null,
  );
  if (retired) {
    const [row] = await findProductEntriesByIds([retired.productEntryId]);
    throw new ConflictError({
      messageKey: "cart.variant_retired",
      params: { title: row?.title ?? retired.productEntryId },
    });
  }

  // A cap lowered while the line sat in the cart: the line is refused with its
  // title and the cap, before anything is held or priced.
  const overCap = cart.lines.find((line) => {
    const max = line.productUnitId ? units.get(line.productUnitId)?.maxPerOrder : null;
    return max != null && line.quantity > max;
  });
  if (overCap) {
    const [row] = await findProductEntriesByIds([overCap.productEntryId]);
    throw new ValidationError(
      { lines: "cart.max_per_order" },
      {
        messageKey: "cart.max_per_order",
        params: {
          max: units.get(overCap.productUnitId!)!.maxPerOrder!,
          title: row?.title ?? overCap.productEntryId,
        },
      },
    );
  }

  // --- the earlier unpaid order from this basket gives way (#275) ------------
  // After the refusals above, which the earlier order does not change, and
  // BEFORE the basket is priced: the earlier order is still holding its pieces
  // and its coupon uses, and a code limited to one use, priced while that use
  // is held, is dropped from the basket. `supersede.ts` says what is refused.
  const { superseded, known } = options.supersede
    ? await supersedeUnpaidOrders(cart, userId)
    : { superseded: [], known: [] };

  const view = await buildCartView(cart);
  if (view.lines.length === 0) throw new BadRequestError({ messageKey: "cart.empty" });

  // The order currency, needed by both the shipping quote and the money below.
  const currency = view.contexts.price.currency;

  const composition = await composeOrder({
    userId,
    currency,
    priceContext: view.contexts.price,
    lines: [
      ...view.lines.map((line) => ({
        // The line's own key: two sizes of one product are two lines.
        id: line.lineKey,
        productEntryId: line.productId,
        quantity: line.quantity,
        unitPriceMinor: line.unitPriceMinor,
        kind: line.kind,
        lineKind: line.lineKind,
      })),
      // The gift packaging the basket chose, at its price (0 for a free one):
      // priced and taxed as goods, never shipped, weighed or held.
      ...(packagingChosen(view)
        ? [
            {
              id: GIFT_PACKAGING_LINE_ID,
              productEntryId: null,
              quantity: 1,
              unitPriceMinor: view.giftPackagingCharge!.priceMinor,
              kind: GIFT_PACKAGING_STORED_KIND,
              lineKind: GIFT_PACKAGING_LINE_KIND,
            },
          ]
        : []),
    ],
    discountMinor: view.money.discountMinor,
    couponCodes: view.coupons.map((coupon) => coupon.code),
    freeShipping: view.coupons.some((coupon) => coupon.freeShipping),
    // WHICH rules each code was redeemed under, frozen with the money (#687).
    couponVersions: view.coupons.map((coupon) => ({
      code: coupon.code,
      rulebookVersionId: coupon.rulebookVersionId,
      basis: coupon.rulesBasis,
    })),
    shipping: {
      methodId: body.shippingMethodId,
      methodKey: body.shippingMethodKey,
      // A place named without its city reads the city from the place.
      address: body.address ? await checkedAddressExtras(await fillFromPlace(body.address)) : null,
      deliverySlotId: body.deliverySlotId ?? null,
      deliveryDate: body.deliveryDate ?? null,
      deliveryFormAnswers: body.deliveryFormAnswers ?? null,
    },
    customerLocation: {
      billingCountry: body.billingCountry ?? null,
      ipCountry: ipCountry ?? null,
    },
  });

  // A download or a service is taxed where the customer is, and this checkout
  // was told nothing about where that is (#1324): no billing country, no
  // address, no country from the edge. The tax engine answered with the shop's
  // own establishment because it had nothing else; charging that is the
  // defect, so the customer is asked, before anything is held.
  if (
    Object.values(composition.taxContexts).some(
      (context) =>
        context.behavior !== "NONE" &&
        context.snapshot.originCountry !== null &&
        context.place.reason === "fallback_origin" &&
        context.place.evidence.items.length === 0,
    )
  ) {
    throw new ValidationError(
      { billingCountry: "checkout.billing_country_required" },
      { messageKey: "validation.failed" },
    );
  }
  return { view, composition, superseded, known };
}

/** The order from a basket {@link priceCheckout} priced: the holds, the wallet, the write. */
async function placePricedOrder(
  cart: CartWithLines,
  body: CheckoutBody,
  userId: string | null,
  locale: string | null | undefined,
  acceptance:
    { ipAddress?: string | null; deviceId?: string | null; personal: boolean } | null | undefined,
  priced: PricedCheckout & {
    config: Awaited<ReturnType<typeof getCheckoutConfig>>;
    contact: OrderContact;
    currency: CartView["contexts"]["price"]["currency"];
  },
): Promise<OrderWithDetail> {
  const { config, contact, view, composition, superseded, known, currency } = priced;
  const { money, shipping } = composition;

  // --- hold the pieces (all-or-nothing) --------------------------------------
  // 🔴 #854, a THIRD door the issue did not name. The holds checkout places are
  // reservations, so their expiry is the shop's `reserve_ttl_hours` — and this
  // call resolved it against no content type at all, so a per-type rule was
  // skipped here exactly as it was at the two cart doors. Leaving it would have
  // meant a piece held for 48 hours by checkout and 2 hours by the reserve
  // button, on one shop, with one rule written.
  const { ttlHours } = await getReservationConfig(PRODUCT_TYPE_KEY);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  // Only stock-holding lines are held (AC7): a file has no single copy to lose,
  // and putting one through the hold would fail on a piece that was never in
  // stock to begin with.
  // The pieces this checkout must be holding when it claims. `holdCartForCheckout`
  // creates at most one reservation per distinct entry, so this is also the set
  // the cart owns once it returns cleanly.
  // Each line's own unit (M79 T79.5): the hold on size M is not a hold on L.
  const holdKey = (piece: { productEntryId: string; productUnitId: string | null }) =>
    `${piece.productEntryId}:${piece.productUnitId ?? ""}`;
  const requiredPieces = view.lines
    .filter((l) => l.lineKind.holdsStock)
    .map((l) => ({
      productEntryId: l.productId,
      productUnitId: l.productUnitId,
      quantity: l.quantity,
    }));
  const unavailable = await holdCartForCheckout(
    requiredPieces,
    cart.id,
    expiresAt,
    config.autoReserve,
  );
  if (unavailable) {
    throw new ConflictError({ messageKey: "checkout.piece_unavailable" });
  }

  // --- line snapshots (with the product reference) ---------------------------
  const refById = new Map(
    [...composition.entries.values()].map((entry) => {
      const ref = (entry.data as { reference?: unknown } | null)?.reference;
      return [entry.id, typeof ref === "string" ? ref : null];
    }),
  );

  // The slot is booked in the SAME transaction as the order (T29.22 AC3/AC4): a
  // full slot throws, the order rolls back, and the customer gets a 409 rather
  // than a paid order with no delivery seat.
  // 🔴 THE CART'S HOLDS ARE WHAT THIS CHECKOUT CLAIMS (#863).
  //
  // `holdCartForCheckout` above is all-or-nothing against a DIFFERENT cart and
  // deliberately not against this one — a piece already held by this cart is
  // kept, because a retried checkout must not lose its own hold. That is right
  // for a retry and wrong for a second checkout: both passed, both created an
  // order, and one one-of-one piece was sold twice.
  //
  // So the holds move to the order inside the order's own transaction, and the
  // move is the claim: `transferHoldToOrder` matches only a hold this cart is
  // STILL holding, so the second checkout gets nothing and the whole order
  // rolls back. Read before the transaction rather than inside it because the
  // id list is what is being claimed, not a decision taken from it.
  //
  // 🔴 …and an EMPTY list claims nothing (#1083). The loop below never runs, no
  // conditional write is attempted, and the order commits — so the checkout that
  // claimed nothing was indistinguishable from the one that claimed everything.
  // The window is between the two statements above: a caller gets past
  // `holdCartForCheckout` while the piece is still its own cart's, and reads the
  // holds after the winner's transfer has committed. Under load that is ordinary
  // scheduling; staggering eight callers produced four orders for one piece.
  //
  // So what is checked is COVERAGE, not a count and not emptiness: every piece
  // this checkout needs must still be held by this cart. A count would pass a
  // cart that lost one piece and kept a stale hold for a line since removed, and
  // "the list is empty" says nothing about a cart that legitimately holds none.
  const held = await listCartHolds(cart.id);
  const stillHeld = new Set(held.flatMap((hold) => [holdKey(hold), hold.productEntryId]));
  const takenAway = requiredPieces.filter(
    (piece) => !stillHeld.has(piece.productUnitId ? holdKey(piece) : piece.productEntryId),
  );
  if (takenAway.length > 0) {
    // The same answer a piece somebody else is holding gets, because that is
    // exactly what it now is.
    throw new ConflictError({ messageKey: "checkout.piece_unavailable" });
  }
  const cartHoldIds = held.map((hold) => hold.id);

  // The document this checkout agrees to, at its current version (F-522). Read
  // once, here, so the version on the order and the acceptance written beside
  // it are the same one even if a newer version takes effect mid-request. Null
  // when none is configured or none is in force: the typed setting stands.
  const termsDocumentKey = await resolveCheckoutTermsDocumentKey();
  const terms = termsDocumentKey ? await currentVersionOf(termsDocumentKey) : null;

  const booking = shipping.delivery?.booking ?? null;
  const hooks = {
    afterCreate: async (tx: Prisma.TransactionClient, order: OrderWithDetail) => {
      // A signed-in buyer who ticked the box has accepted that version: written
      // with the order, so neither exists without the other. A guest has no
      // account to hold it, and the order's own version is their record.
      if (terms && userId && acceptance?.personal) {
        await recordAcceptanceIn(tx, userId, terms, acceptance);
      }
      // From here the order's workflow settles or releases the hold, on the
      // order's clock: an unpaid order may wait for days, and the sweep must
      // not touch it. A hold the sweep already gave back refuses, and the
      // order is not written.
      if (walletHoldId) await walletApi.keepOpenInTx(tx, walletHoldId);
      for (const holdId of cartHoldIds) {
        if (!(await transferHoldToOrder(holdId, order.id, tx, cart.id))) {
          // Somebody else's checkout of this same cart already took it. The
          // same answer a piece somebody else is holding gets, because that is
          // what it now is.
          throw new ConflictError({ messageKey: "checkout.piece_unavailable" });
        }
      }
      // A basket with nothing to hold has no such claim: two checkouts of it at
      // one moment placed two orders (#356). After the holds, so goods are still
      // refused by the piece.
      const other = await cartOrderedMeanwhile(tx, cart.id, [...known, order.id]);
      if (other) {
        throw new ConflictError({
          messageKey: "checkout.in_progress",
          // The order the other request placed, so the page can go to it.
          ...(isBuyersOrder(other, cart, userId)
            ? { details: { orderId: other.id, orderNumber: other.orderNumber } }
            : {}),
        });
      }

      if (booking) {
        const result = await bookSlotAtomic(tx, {
          slotId: booking.slotId,
          slotDate: booking.slotDate,
          orderId: order.id,
        });
        if (!result.ok) {
          throw new ConflictError({
            messageKey:
              result.reason === "full"
                ? "checkout.delivery_slot_full"
                : "checkout.delivery_slot_invalid",
          });
        }
      }

      // 🔴 THE REDEMPTION IS CLAIMED HERE, NOT COUNTED LATER (#829).
      //
      // The caps used to be decided by `buildContext` against a count of paid
      // orders, and the order was written afterwards in a different
      // transaction, so two concurrent redemptions of the last use both passed.
      // The claim takes the rulebook's row lock, re-reads the counts under it
      // and writes the row — and if it refuses, this whole transaction rolls
      // back, so the loser gets a 409 and no order.
      //
      // EVERY applied code, not just `view.coupons[0]`. The order records one
      // code on its column and the rest on the snapshot, and a cap is per CODE:
      // counting only the first left codes 2..n of a stacked promotion
      // uncapped, which is the same hole one level down.
      //
      // LAST in this hook, after the holds and the slot, because the desk's
      // finalisation takes the same lock in the same position. Two paths that
      // took these locks in different orders would deadlock, rarely, under
      // exactly the load that makes a promotion worth capping.
      for (const applied of view.coupons) {
        await claimCouponRedemption(tx, {
          code: applied.code,
          rulebookVersionId: applied.rulebookVersionId,
          discountMinor: applied.discountMinor,
          orderId: order.id,
          userId,
          organizationId: order.organizationId,
        });
      }
    },
  };

  // --- pay with store credit (M29 T29.17c) -----------------------------------
  // Resolve how much the wallet covers and BLOCK it with a hold before the order
  // exists: the hold is the serialization point, so two concurrent checkouts
  // spending the same balance cannot both pass — the loser gets a 409 and no
  // order (AC2). The card is then charged only for the remainder (AC4), or, when
  // the wallet covers everything, the order is settled straight away with no card
  // step at all (AC5). The whole block is skipped when the feature is off (AC9).
  let walletId: string | null = null;
  let walletHoldId: string | null = null;
  let walletHoldIsOurs = false;
  let walletAppliedCents = 0;
  if (
    userId &&
    body.useWallet === true &&
    composition.saleValues.wallet_usable_at_checkout !== false &&
    (await isFeatureEnabled(WALLET_FEATURE))
  ) {
    const resolved = await resolveCheckoutWallet(userId, currency.code, body.walletId ?? null);
    if (resolved) {
      walletAppliedCents = Math.min(resolved.availableMinor, money.totalMinor);
      // Nothing to apply, yet the caller explicitly asked to pay from the
      // balance. Falling through here is what BUG-WALLET-02 actually was: the
      // loser of a concurrent checkout read `availableMinor` AFTER the winner's
      // hold committed, saw 0, skipped the block below entirely, and completed
      // as an ordinary card order — so both checkouts succeeded and the
      // instrument silently changed under the customer.
      //
      // `placeHold` was never the hole. It locks the wallet and re-checks funds,
      // so it correctly refuses the loser whenever it is reached; the outcome
      // only depended on whether the loser reached it at all, which is what made
      // the failure look intermittent.
      if (walletAppliedCents <= 0) {
        throw new ConflictError({ messageKey: "wallet.insufficient_funds" });
      }
      {
        const { hold, created } = await walletApi.hold(
          {
            owner: { userId, walletId: resolved.wallet.id },
            currencyCode: currency.code,
            amountMinor: walletAppliedCents,
            kind: "order_payment",
            reference: { type: "cart", id: cart.id },
            reason: WALLET_ENTRY_REASON.checkout,
            // Idempotent per cart: a retried checkout reuses the same hold rather
            // than blocking the balance twice.
            idempotencyKey: await cartHoldKey(cart.id),
          },
          // With the wallet's own expiry, until the order exists (#1378). A
          // process that dies between this line and the order leaves a hold
          // the sweep gives back; the order takes it onto its own clock when
          // it is written (`afterCreate`, above).
        );
        walletId = resolved.wallet.id;
        walletHoldId = hold.id;
        walletHoldIsOurs = created;
      }
    }
  }

  let order: OrderWithDetail;
  try {
    order = await createOrder(
      {
        // The cart's organisation, not the request's: a storefront request has
        // no acting organisation to read (#707).
        organizationId: cart.organizationId,
        userId,
        placedByOwner: userId !== null,
        email: contact.email,
        phone: contact.phone,
        // #862 — the guest's credential for this order, and the only one they
        // get. A user order has an owner; a guest order had nothing but its id,
        // which is unguessable and is not secret. The cart token is something
        // the guest ALREADY holds, so there is no new artefact to deliver or
        // lose, and only the hash is stored.
        guestTokenHash: userId === null && cart.token ? hashOpaqueToken(cart.token) : null,
        cartId: cart.id,
        locale: locale ?? null,
        stateKey: composition.stateKey,
        workflowVersion: composition.workflowVersion,
        // T63.5 AC 6 — the desk and the storefront take the same value
        // from the same composition. Two paths to one answer is the shape
        // M39's money powers were separated to avoid.
        priorityHandling: composition.priorityHandling,
        currency: currency.code,
        subtotalCents: money.subtotalMinor,
        discountCents: money.discountMinor,
        shippingCents: money.shippingMinor,
        totalCents: money.totalMinor,
        netCents: money.netMinor,
        vatCents: money.taxMinor,
        shippingVatInclusive: config.shippingVatInclusive,
        ...(composition.rulesSnapshot
          ? { rulesSnapshot: composition.rulesSnapshot as unknown as Prisma.InputJsonValue }
          : {}),
        taxBreakdown: money.breakdown as unknown as Prisma.InputJsonValue,
        taxSnapshot: composition.taxSnapshot as unknown as Prisma.InputJsonValue,
        // The order records one code on the column; the full list lives on the
        // snapshot, which is what an audit of redemptions reads.
        couponCode: view.coupons[0]?.code ?? null,
        giftPackaging: view.money.giftPackaging,
        deliveryRequest: body.deliveryRequest ?? null,
        deliveryType: shipping.deliveryType,
        shippingMethodTitle: shipping.methodTitle,
        shippingCourier: shipping.method?.courier ?? null,
        ...(shipping.shipTo ? { shipTo: shipping.shipTo as unknown as Prisma.InputJsonValue } : {}),
        consentAcceptedAt: new Date(),
        consentDocVersion: config.consentDocVersion,
        termsVersionId: terms?.versionId ?? null,
        ...(shipping.delivery?.formAnswers
          ? {
              deliveryFormAnswers: shipping.delivery
                .formAnswers as unknown as Prisma.InputJsonValue,
            }
          : {}),
        lines: [
          ...view.lines.map((l) => ({
            productEntryId: l.productId,
            // Which unit was sold, recorded beside the snapshot rather than
            // instead of it (M38 T38.1d AC5).
            productUnitId: l.productUnitId,
            quantity: l.quantity,
            title: l.title,
            reference: refById.get(l.productId) ?? null,
            unitPriceCents: l.unitPriceMinor,
            // Snapshotted, not looked up later: an entry may be re-typed, and the
            // invoice must still say what was actually sold (AC).
            kind: l.kind,
            netCents: composition.lineMoney.get(l.lineKey)?.netMinor ?? null,
            taxCents: composition.lineMoney.get(l.lineKey)?.taxMinor ?? null,
            taxClassKey: composition.lineMoney.get(l.lineKey)?.taxClassKey ?? null,
          })),
          // The packaging, frozen by name and price: the option may change or go.
          // Written at 0 too, so the order says which wrapping was chosen.
          ...(packagingChosen(view)
            ? [
                {
                  productEntryId: null,
                  productUnitId: null,
                  quantity: 1,
                  title: view.giftPackagingCharge!.name,
                  reference: view.giftPackagingCharge!.key,
                  unitPriceCents: view.giftPackagingCharge!.priceMinor,
                  // Its own kind, so the desk and an edit never weigh or ship it.
                  kind: GIFT_PACKAGING_STORED_KIND,
                  origin: GIFT_PACKAGING_ORIGIN,
                  netCents: composition.lineMoney.get(GIFT_PACKAGING_LINE_ID)?.netMinor ?? null,
                  taxCents: composition.lineMoney.get(GIFT_PACKAGING_LINE_ID)?.taxMinor ?? null,
                  taxClassKey:
                    composition.lineMoney.get(GIFT_PACKAGING_LINE_ID)?.taxClassKey ?? null,
                },
              ]
            : []),
        ],
        walletId,
        walletHoldId,
        walletAppliedCents,
      },
      hooks,
    );
  } catch (err) {
    // The order did not come into being (a full delivery slot, a numbering
    // exhaustion). Free the store credit we blocked so it is not stranded.
    // Two checkouts of one basket share one hold (F-131): only the one that
    // placed it gives it back, and not when the other's order has taken it.
    if (walletHoldId && walletHoldIsOurs) {
      await walletApi.releaseUnlessKept(walletHoldId).catch(() => {});
    }
    throw err;
  }

  // The basket reached checkout, so an abandoned-basket reminder is about a
  // basket nobody abandoned (M41 T41.5b AC3). The cart itself is left intact
  // until payment, which is why this cannot be inferred from the cart being
  // gone — it is a fact only this path knows.
  await cancelRemindersFor("cart", cart.id, "the basket was checked out");

  // Each order this one replaced says which (#275): an operator who opens the
  // cancelled one finds the order the buyer placed instead.
  for (const earlierId of superseded) {
    await appendOrderEvent(earlierId, {
      type: SUPERSEDED_REASON,
      messageKey: "order.event.superseded",
      params: { orderNumber: order.orderNumber },
      metadata: { supersededBy: order.id, orderNumber: order.orderNumber },
    });
  }

  await notifyOrderPlaced(order);

  // Nothing to charge: store credit covered it (M29 T29.17c), or a code or a
  // price took it to zero. Settled straight through the workflow, with no card
  // step and no PaymentIntent (AC5): `settle_payment`'s effects turn a wallet hold
  // into a debit and mark the order paid. Partial coverage leaves the order
  // PENDING for the card, and the hold settles when the webhook drives the same
  // transition.
  if (await settleOrderWithNothingToPay(order)) order = (await findOrderById(order.id)) ?? order;

  return order;
}

/** What `POST /checkout/preview` answers: the order's money, and what the wallet would cover. */
export interface CheckoutPreview {
  currencyCode: string;
  money: {
    /** The lines, the gift packaging's line included. */
    subtotalMinor: number;
    /** How much of the subtotal is the gift packaging (0 for none). */
    giftPackagingMinor: number;
    discountMinor: number;
    shippingMinor: number;
    taxMinor: number;
    totalMinor: number;
  };
  /**
   * The store credit `useWallet` would apply: `appliedMinor` of the total, and
   * `shortfallMinor`, what the balance lacks to pay all of it. Null when the
   * wallet was not asked for or cannot pay (the feature off, the shop not
   * allowing it, a guest, no wallet in the order's currency).
   */
  wallet: { appliedMinor: number; shortfallMinor: number } | null;
  /** What is left to pay by another method: the total less the wallet's part. */
  payableMinor: number;
  /** The figure to send back as `expectedTotalMinor` when placing the order. */
  expectedTotalMinor: number;
}

/**
 * The order a checkout of this basket would place, priced and not placed.
 *
 * The same pricing as {@link createOrderFromCart}, through {@link priceCheckout}
 * and so {@link composeOrder}, with the same refusals for the same reasons: a
 * storefront shows the figure the order will be charged, the shipping and the
 * tax at the real address included, before the buyer agrees to anything.
 *
 * Nothing is written for the order: no order, no hold on a piece or on the
 * wallet, no supersede of an earlier unpaid order, no redemption. The basket
 * is read as `GET /cart/` reads it, so a code that no longer applies leaves the
 * basket as it would on a cart read. The wallet is only asked how much it has.
 */
export async function previewCheckout(
  cart: CartWithLines,
  body: Omit<CheckoutBody, "consentAccepted">,
  userId: string | null,
  ipCountry?: string | null,
): Promise<CheckoutPreview> {
  const config = await getCheckoutConfig();
  if (!userId && !config.guestEnabled) {
    throw new ForbiddenError({ messageKey: "checkout.signin_required" });
  }
  const { view, composition } = await priceCheckout(cart, body, userId, ipCountry ?? null, {
    supersede: false,
  });
  const { money } = composition;
  const currency = view.contexts.price.currency;

  let wallet: CheckoutPreview["wallet"] = null;
  if (
    userId &&
    body.useWallet === true &&
    composition.saleValues.wallet_usable_at_checkout !== false &&
    (await isFeatureEnabled(WALLET_FEATURE))
  ) {
    const resolved = await resolveCheckoutWallet(userId, currency.code, body.walletId ?? null);
    if (resolved) {
      const appliedMinor = Math.max(0, Math.min(resolved.availableMinor, money.totalMinor));
      wallet = { appliedMinor, shortfallMinor: money.totalMinor - appliedMinor };
    }
  }

  return {
    currencyCode: currency.code,
    money: {
      subtotalMinor: money.subtotalMinor,
      giftPackagingMinor: view.giftPackagingCharge?.priceMinor ?? 0,
      discountMinor: money.discountMinor,
      shippingMinor: money.shippingMinor,
      taxMinor: money.taxMinor,
      totalMinor: money.totalMinor,
    },
    wallet,
    payableMinor: money.totalMinor - (wallet?.appliedMinor ?? 0),
    expectedTotalMinor: money.totalMinor,
  };
}
