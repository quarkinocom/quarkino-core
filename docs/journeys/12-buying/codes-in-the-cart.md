# Codes in the cart

A buyer types a code and sees what it takes off. A code is a promise made elsewhere ([10-promotions-tax-shipping](../README.md)); here it is tried, kept, lost and removed.

## Who, and what must be true first

- **Visitor or customer** with a cart ([cart.md](cart.md)).
- Switches `cart` and `coupons`. With `coupons` off these three routes are gone and codes already carried are dropped on the next read with `coupon.no_longer_available`.
- `coupons_max_per_cart` of the product type: 1 by default, 0 means none.
- The code exists in this organisation, is active and its rules hold.

## The map

```mermaid
stateDiagram-v2
  [*] --> Carried: "POST /cart/coupon"
  Carried --> Carried: "read again, still holds"
  Carried --> Dropped: "read again, no longer holds"
  Carried --> [*]: "DELETE"
  Dropped --> [*]: "told once"
  Carried --> Held: "order made"
  Held --> Confirmed: "order paid"
  Held --> Released: "order cancelled"
  Confirmed --> Released: "paid order cancelled"
```

## Journeys

### J1. A buyer enters a code

**Where they are.** The basket, one code field.

1. They type `spring` → `POST /cart/coupon` with `code` → 200 with the basket; the code comes back in its own spelling with what it took off, and a description in the request's language when there is one.
2. If a second code is allowed, it is judged against what the first left: two codes of a half leave a quarter.

**Result.** The code is on the cart together with the version of its rules at that moment, so that a later change of the promotion does not change what was promised, for as long as a basket holds its pieces (`reserve_ttl_hours`, 48 by default); after that the current published version applies and the code's `rulesBasis` reads `fallback` (F-485) [src/services/coupon/coupon-cart.service.ts]. Nothing is spent yet: a use is claimed when the order is made.

**If, and else.**

| What is different                                                                                | Answer                                                     | What the person sees                                                                                                  | What next                                                              |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Codes are not taken here                                                                         | 422 `coupon.codes_disabled`                                | A field that never works                                                                                              | **Dead end**; the cart does not say it, so the field cannot be hidden  |
| Unknown, inactive, or another organisation's                                                     | 422 `coupon.code_invalid`, one answer for all              | "Not a valid code"                                                                                                    | Check the spelling                                                     |
| Already carried; second click; a retry                                                           | 422 `coupon.already_applied`                               | Error for something that worked                                                                                       | Treat as success                                                       |
| One code too many                                                                                | 422 `coupon.max_per_cart` with `max`                       | "At most 1"                                                                                                           | Remove the other first; there is no swap                               |
| A rule does not hold: total too small, not these goods, not this country, spent, not this person | 422 with the rule's own key, or `coupon.not_eligible_cart` | The reason, when the rule has words; an amount (`coupon.min_subtotal`) in the cart's currency and the shop's language | Change the basket                                                      |
| A rule about the destination, and a guest                                                        | Refused                                                    | "Not eligible" with no address ever asked                                                                             | **Dead end** for a guest: the address is only known at the checkout    |
| The same, signed in                                                                              | Judged by their default address                            | May hold here and fail at the checkout, or the other way                                                              | Set the default address ([address book](../02-people/address-book.md)) |
| Empty basket                                                                                     | Usually the rule's refusal                                 | —                                                                                                                     | Add first                                                              |
| Uses all spent by orders that are still waiting for payment                                      | 422 "spent"                                                | —                                                                                                                     | Uses come back when those orders are cancelled                         |
| Network lost                                                                                     | The code may be on                                         | —                                                                                                                     | Read the basket                                                        |
| `coupons` off                                                                                    | 404                                                        | —                                                                                                                     | —                                                                      |

**What else changes.** The total, the tax in it. No audit, no event.

**Order and time.** There is no limit of its own on tries; the general ceiling applies (100 a minute by default), so guessing codes is cheap. Who comes first decides when a code has one use left, and that is decided at the checkout, not here.

**Can it be taken back.** J2.

### J2. A buyer takes a code off

1. The cross beside a code → `DELETE /cart/coupon/{code}` → 200 with the basket.
2. "Remove all codes" → `DELETE /cart/coupon` → 200, also when there was none.

**If, and else.** A code that is not carried: 404 `coupon.not_found` (a second click, another tab, or already dropped): the screen reads the basket and is content. Spelling is matched as it is on entry. Removing the first of two lets the second be judged against the full price on the next read. A code with a slash or space in it must be encoded in the path (_unverified_ whether such codes may be made).

**Can it be taken back.** Enter it again; it is then judged by the rules of now, not of the first time.

### J3. A code stops holding while the buyer shops

1. They remove the piece that made the total large enough. The answer, or the next `GET /cart/`, has the code in `couponsDropped` with a sentence, and the row is gone.
2. They put the piece back. The code does not return by itself.

**If, and else.** The promotion was changed: the frozen rules still hold, until `reserve_ttl_hours` after the code was entered; then the rules of now are used (`fallback`). The frozen rules cannot be read: the rules of now are used (`fallback`). The code was switched off: dropped, because being active is not frozen. The limit was lowered: the surplus goes. The codes were merged at sign-in: they keep the rules they were entered under. At the checkout a code's last use may have gone to another buyer: 409, the order is not made ([checkout](checkout.md)).

**Order and time.** The drop is written by a read and told once.

## Seen as a product

1. **Fixed (F-132):** a code merged at sign-in keeps the rules it was entered under.
2. **Fixed (F-643):** the scenario document of entering a code now says the `coupons` switch gates it, with 404 when it is off (`docs/endpoints/scenarios/cart/POST_cart_coupon.md`, S9 to S9c).
3. Guessing is limited only by the general ceiling: a stricter limit for codes is cheap.
4. A dropped code could come back when its reason goes.
5. "How many codes, and are codes taken" belongs in the cart's answer.
6. A guest with a code for one country is refused before anybody asked the country.

## Operations told here

| Operation                    | Journey | Scenario document                                                                       |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `POST /cart/coupon`          | J1      | [POST_cart_coupon.md](../../endpoints/scenarios/cart/POST_cart_coupon.md)               |
| `DELETE /cart/coupon`        | J2      | [DELETE_cart_coupon.md](../../endpoints/scenarios/cart/DELETE_cart_coupon.md)           |
| `DELETE /cart/coupon/{code}` | J2      | [DELETE_cart_coupon_code.md](../../endpoints/scenarios/cart/DELETE_cart_coupon_code.md) |
