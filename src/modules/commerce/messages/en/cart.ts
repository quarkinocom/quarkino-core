/** English catalog — cart & reservations (M27 T27.8 batch C). */
export const enCart: Readonly<Record<string, string>> = {
  "cart.not_found": "Cart not found.",
  "cart.product_not_found": "Product not found.",
  "cart.piece_unavailable_now": "This piece can't be added right now.",
  "cart.piece_no_longer_available": "This piece is no longer available.",
  "cart.piece_already_in_cart": "This piece is already in your cart.",
  "cart.variant_required": "Choose which variant of this product you want.",
  // Quantity (#246). No number in either: how much a shop has is not said.
  "cart.max_per_order": "At most {max} of this item can be bought in one order.",
  "cart.quantity_unavailable": "That many of this item can't be added to your cart.",
  "cart.line_not_found": "That item is not in your cart.",
  "cart.variant_retired":
    "“{title}” is no longer sold in the variant in your cart. Remove it, or choose another.",
  "cart.reservations_disabled": "Reservations are currently disabled.",
  "cart.piece_unavailable_to_reserve": "This piece is no longer available to reserve.",
  "cart.empty": "Your cart is empty.",
  "cart.pieces_unavailable_to_reserve": "One or more pieces are no longer available to reserve.",
  // The sale period (M55 T55.8). Two keys rather than one, because "back on the
  // 1st of June" and "the season ended on the 31st" are different things to say.
  "cart.sale_not_started": "This piece goes on sale on {date}.",
  "cart.sale_ended": "This piece was on sale until {date}.",
  // Pricing guards (M29 T29.9)
  "cart.pricing_disabled": "This shop is not selling at the moment.",
  "cart.currency_mismatch": "The cart cannot mix currencies ({currencies}).",
  // Gift packaging: a choice the shop no longer offers in this currency.
  "cart.gift_packaging_unavailable": "That gift packaging is not available for this cart.",
  // The shop's gift packaging options, as an operator manages them.
  "gift_packaging.not_found": "That gift packaging option does not exist.",
  "gift_packaging.key_taken": "Another gift packaging option already uses the key “{key}”.",
  "gift_packaging.name_required": "A gift packaging option needs a name.",
  "gift_packaging.currency_repeated": "Give each currency one price.",
  "gift_packaging.currency_unknown": "These currencies are not configured: {codes}.",
};
