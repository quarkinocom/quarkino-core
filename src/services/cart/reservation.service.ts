import {
  reserveManyAtomic,
  reserveProduct,
} from "../../repositories/cart/reservation.repository.js";
import type { CartWithLines } from "../../repositories/cart/cart.repository.js";
import { getReservationConfig } from "../commerce/commerce-settings.js";
import { resolveActiveLines } from "./cart-lines.js";
import { assertOnSale } from "./cart.service.js";
import { buildPriceContext } from "../catalog/price.service.js";
import type { PriceContext } from "../catalog/price-resolver.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";
import { ConflictError, ForbiddenError } from "../../utils/app-error.js";

export interface PlacedReservation {
  id: string;
  productEntryId: string;
  expiresAt: Date;
}

/**
 * Places a hold on one piece, honouring the admin-tunable settings: if
 * reservations are switched off it's refused (403), otherwise the hold's expiry
 * is `now + reserve_ttl_hours`. A piece that isn't `in_stock` (already
 * reserved/sold) is refused with a 409.
 */
export async function placeReservation(
  productEntryId: string,
  cartId: string | null,
): Promise<PlacedReservation> {
  // The same guard the cart door uses (M55 T55.8 AC9). One function, two
  // callers: a hold placed on something that cannot be bought is a hold that
  // takes a piece off the shelf for nobody.
  await assertOnSale(productEntryId);
  // 🔴 #854. The type key, so a per-type reservation rule reaches this door.
  // Without it `resolveSaleRules` is asked about no type at all, the type rule
  // is skipped entirely, and an operator's "Reserve the piece: off" on the shop
  // type read back exactly as written and did nothing.
  //
  // `PRODUCT_TYPE_KEY` and not the entry's OWN content type, which this function
  // could resolve from `productEntryId`. Two reasons, and the second is the one
  // that decides it: every other commerce reader on this path resolves against
  // `PRODUCT_TYPE_KEY` — the price context, shipping, the wallet, coupons — so
  // a different choice here would make the reservation rule the one answer that
  // disagrees about which shop it is in. And `reserveCart` below holds a whole
  // cart all-or-nothing, so it must choose ONE rule however many types its lines
  // span; the two doors answering differently for the same piece is precisely
  // what this issue is about.
  const { enabled, ttlHours } = await getReservationConfig(PRODUCT_TYPE_KEY);
  if (!enabled) {
    throw new ForbiddenError({ messageKey: "cart.reservations_disabled" });
  }

  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const reservation = await reserveProduct(productEntryId, cartId, expiresAt);
  if (!reservation) {
    throw new ConflictError({ messageKey: "cart.piece_unavailable_to_reserve" });
  }
  return { id: reservation.id, productEntryId, expiresAt: reservation.expiresAt };
}

/**
 * Places a hold on **every** in-cart piece, all-or-nothing: if any piece isn't
 * available the whole reservation is rolled back and a 409 is thrown. Refused
 * (403) when reservations are disabled, and (409) for an empty cart. A piece
 * the cart already holds is kept as it is, so reserving twice is not a refusal
 * (#1137).
 *
 * Returns nothing. It used to return the `expiresAt` it passed down, which is
 * false for every piece the cart already held: a kept hold keeps its own end.
 * The route answers with the cart, and each hold's real end is on its row.
 */
/** What a reserve resolved on its way, so the view it answers with need not. */
export interface ResolvedBasket {
  priceCtx: PriceContext;
  lines: Awaited<ReturnType<typeof resolveActiveLines>>;
}

export async function reserveCart(cart: CartWithLines): Promise<ResolvedBasket> {
  // 🔴 #854. The same type key `buildPriceContext` is given three lines below —
  // it was already in this function, and the reservation rule was resolved
  // without it. See `placeReservation` above for why it is this key.
  const { enabled, ttlHours } = await getReservationConfig(PRODUCT_TYPE_KEY);
  if (!enabled) throw new ForbiddenError({ messageKey: "cart.reservations_disabled" });

  // Reserving cares only about which pieces are still live, but line
  // resolution now speaks through the price context, so it is built here too.
  const priceCtx = await buildPriceContext({ typeKey: PRODUCT_TYPE_KEY, userId: cart.userId });
  const resolved = await resolveActiveLines(cart, priceCtx);
  const { lines } = resolved;
  if (lines.length === 0) throw new ConflictError({ messageKey: "cart.empty" });

  // Only stock-holding lines are held (M29 T29.15 AC7). A basket of files has
  // nothing to reserve, so reserving it is a no-op that still succeeds — the
  // customer asked to hold their basket and nothing stands in their way.
  const holdable = lines.filter((line) => line.lineKind.holdsStock);

  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  const unavailable = await reserveManyAtomic(
    // Each line's own unit (M79 T79.5): holding size M does not hold size L.
    holdable.map((l) => ({
      productEntryId: l.productId,
      productUnitId: l.productUnitId,
      quantity: l.quantity,
    })),
    cart.id,
    expiresAt,
  );
  if (unavailable) {
    throw new ConflictError({ messageKey: "cart.pieces_unavailable_to_reserve" });
  }

  // Handed back rather than dropped (#1145): the caller renders the cart view
  // next, and rendering it meant resolving this same basket a second time.
  return { priceCtx, lines: resolved };
}
