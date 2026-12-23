# Holds

A one-of-one piece can be in one basket at a time; a counted unit is held by the line's quantity, so several baskets may hold it while enough are free. A hold is that claim, with an end. This is the desk's window on all of them: whose, until when, and the three things staff may do, lengthen it, take it away, or turn it into a sale.

## Who, and what must be true first

- **List**: `order_desk.list`. **Extend, release, convert**: `order_desk.edit`. Beyond the bounds: the discounts power.
- Switch `checkout`. The sweep that ends expired holds runs also when it is off.
- Settings: 72 hours for one extension, 336 hours for a hold's whole life; a notice to the holder 6 hours before the end (0 switches it off).

## The map

```mermaid
stateDiagram-v2
  [*] --> ACTIVE : cart, checkout or draft
  ACTIVE --> ACTIVE : extend, with a reason
  ACTIVE --> RELEASED : release, with a reason
  ACTIVE --> RELEASED : a cart's hold, time over, sweep every 5 minutes
  ACTIVE --> RELEASED : an order's hold, the draft expires or the order is cancelled
  ACTIVE --> ACTIVE : convert, now belongs to a draft
  ACTIVE --> CONSUMED : sold
```

## Journeys

### J1. An operator looks who has the piece

**Where they are.** "Holds".

1. `GET /admin/reservations/?status=active` → each with its piece, its holder kind (customer, guest, draft, orphaned), since when, until when, how many extensions, the `quantity` it keeps, and `remainingSeconds` counted by the server, so that a wrong clock in the browser does not lie.
2. Sorted by end or by beginning. `status=expiring` means "its time has passed and the sweep has not come": at most some five minutes for a cart's hold. The sweep ends only holds with no order; a hold under an order ends with the order (a draft's expiry, a cancellation or the sale), so a finalised order's hold whose old date has passed stays `expiring` while it still holds the piece (Seen as a product 12).

**Result.** Seen.

**If, and else.**

| What is different            | Answer             | What the person sees | What next                                           |
| ---------------------------- | ------------------ | -------------------- | --------------------------------------------------- |
| None                         | 200, empty         | "Nothing is held"    | —                                                   |
| A particular piece is wanted | There is no search | Pages                | The piece look-up of [a draft](starting-a-draft.md) |
| Holder is a guest            | 200, no name       | "A guest"            | Nobody to call                                      |
| The order behind was deleted | `orphaned`         | —                    | Release                                             |
| Unknown status or sort       | 400                | —                    | —                                                   |
| Session ended                | 401                | —                    | —                                                   |

**What else changes.** Nothing. **Order and time.** A picture of a second. **Can it be taken back.** —

### J2. The customer needs until tomorrow

**Where they are.** One active hold.

1. `POST /admin/reservations/{id}/extend` `{hours: 24, reason}` → 200 with the new end and whether a bound was overridden. The hours are **added to the present end**. An optional `Idempotency-Key` makes a repeat answer the first answer and extend nothing.

**Result.** Later end, one more extension counted.

**If, and else.**

| What is different                  | Answer                                                                     | What the person sees      | What next                   |
| ---------------------------------- | -------------------------------------------------------------------------- | ------------------------- | --------------------------- |
| No reason / spaces                 | 400 / 422 `order_desk.reason_required`                                     | —                         | —                           |
| Hours 0 or over 8 760              | 400                                                                        | —                         | —                           |
| Over 72, or over 336 in all        | 422 `order_desk.hold_extension_over_bound` with both bounds                | —                         | Fewer hours, or a colleague |
| The same, with the discounts power | 200, `overridden: true`                                                    | —                         | —                           |
| Its time has just passed           | 409 `order_desk.hold_already_expired`                                      | —                         | Draft it, if still free     |
| Sold, released, also in between    | 409 `order_desk.hold_not_active`                                           | —                         | —                           |
| It belongs to a finalised order    | 409 `order_desk.hold_ends_with_order`                                      | —                         | It ends with the order      |
| Unknown or foreign                 | 404 `order_desk.hold_not_found`                                            | —                         | —                           |
| Second click, lost network         | 200 again: **48 hours**; with the same `Idempotency-Key`, the first answer | A later end without a key | It cannot be shortened      |
| It belongs to a draft              | 200, and the draft's own end moves to the new end when it was earlier      | —                         | —                           |

**What else changes.** Audit `HoldExtended` with the reason; the row has only the count. The holder is not told, and will be warned 6 hours before the new end if they have an address: the notice's dedupe key carries the extension count, so each new end gets its own warning (`notifyExpiringHolds`).

**Order and time.** The sweep and the extension in one second: the write is conditional on the hold still being `ACTIVE`, so if the sweep wins the extension answers 409 `order_desk.hold_not_active` and writes nothing. **Can it be taken back.** Only by releasing.

### J3. The piece is needed now

1. `POST /admin/reservations/{id}/release` `{reason}` → 200; the piece is free at once.

**Where they are.** One active hold. **Result.** `RELEASED`; somebody on the waiting list may be told; whoever had it **is not**.

**If, and else.**

| What is different                         | Answer                                 | What the person sees                              | What next                                                                                       |
| ----------------------------------------- | -------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| No reason                                 | 400 / 422 `order_desk.reason_required` | —                                                 | —                                                                                               |
| Gone, second click                        | 409 `order_desk.hold_not_active`       | —                                                 | —                                                                                               |
| It is a colleague's draft                 | 200                                    | The draft still has the line and does not hold it | Their finalise will say 200                                                                     |
| It is an **unpaid order's**               | 200                                    | Nothing warns; that customer can still pay        | At payment the order is paid without the piece, with an order event `stock_unavailable_at_sale` |
| The customer is at the payment page       | 200                                    | Their payment may arrive for a piece that is gone | Refund, or find the piece                                                                       |
| A product without variants, several holds | Only the hold pressed goes             | —                                                 | —                                                                                               |

**What else changes.** Audit `HoldReleased`, unmet-demand report. The shopper's cart still lists the piece; the next step there refuses. **Order and time.** Release and checkout at once: the availability decides. **Can it be taken back.** No; hold it again by a draft, if still free.

### J4. A shopper phones: "I have it in my basket, take my order"

**Where they are.** The hold of that customer, and a draft opened for them ([starting a draft](starting-a-draft.md)).

1. `POST /admin/reservations/{id}/convert` with the draft's id and `If-Match: <draft version>` (and an optional `Idempotency-Key`) → 200 with the draft and `couponsDropped`. The hold **moves**: it is never free in between. The price is today's, not the basket's. If the hold ends before the draft, the draft's end is shortened to it.

**Result.** The piece is on the draft; the basket lists it still and no longer holds it.

**If, and else.**

| What is different                                                          | Answer                                                                               | What the person sees                                                                 | What next                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------- |
| Draft changed                                                              | 409 `order_desk.version_stale`                                                       | —                                                                                    | Read                                        |
| No `If-Match`                                                              | 422 `order_desk.version_required`                                                    | —                                                                                    | Send the version                            |
| Not a draft any more                                                       | 409 `order_desk.not_a_draft`                                                         | —                                                                                    | —                                           |
| Hold unknown / not active / over                                           | 404 `order_desk.hold_not_found` / 409 `hold_not_active` / 409 `hold_already_expired` | —                                                                                    | Read the holds                              |
| The piece is already on this draft                                         | 409 `order_desk.piece_already_on_draft`                                              | —                                                                                    | —                                           |
| No longer sellable, or unpublished without `order_desk.unpublished.create` | 422 `order_desk.piece_not_sellable`                                                  | —                                                                                    | —                                           |
| Hold of **another draft** or of an unpaid order                            | 200                                                                                  | The other keeps a line it does not hold; if it is paid, it is paid without the piece | Seen as a product 1                         |
| Draft for another person than the holder                                   | 200                                                                                  | Nothing compares                                                                     | —                                           |
| Second click                                                               | 409 stale                                                                            | Done                                                                                 | —                                           |
| Hold with 20 minutes left                                                  | 200                                                                                  | The draft now has 20 minutes                                                         | Extend the hold: the draft's end follows it |

**What else changes.** Audit `HoldConverted`; draft amounts. The customer is not told.

**Order and time.** Two operators converting one hold: one 200, one 409. **Can it be taken back.** Remove the line; the piece goes to the shelf, not back to the basket.

## Seen as a product

1. **Found (checked):** converting does not ask whose the hold is (`convertHoldToDraft`, src/services/order/order-desk.service.ts:2329-2340; `transferHoldToOrder` asks only that it is `ACTIVE`): one draft can take another draft's or an unpaid order's piece, which then finalises or is paid all the same; since F-090 the payment no longer takes the piece back, it records `stock_unavailable_at_sale` on the order that lost it.
2. **Fixed (F-090):** `releaseHold` ends the hold it was given by its own id (`releaseHoldById`, src/services/cart/reservation-admin.service.ts:354-373, src/repositories/cart/reservation.repository.ts), not every hold on the piece. A cancellation or an expired draft releases that order's own holds (`releaseOrderReservations`).
3. **Fixed (F-124):** `extendHold` writes only where the hold is still `ACTIVE` and answers 409 `order_desk.hold_not_active` otherwise (src/services/cart/reservation-admin.service.ts:322-336).
4. **Fixed (F-091):** a hold under an order no longer ends on its own date: the sweep skips it, extending a finalised order's hold is 409 `order_desk.hold_ends_with_order`, extending a draft's hold moves the draft's end with it, and the expiring-hold notice is sent only for a cart's and a draft's holds (`HOLDS_WITH_THEIR_OWN_END`, src/services/cart/reservation-admin.service.ts).
5. **Fixed (F-122):** a conversion whose draft cannot be priced moves nothing.
6. Extension without an `Idempotency-Key` is not idempotent, and it cannot be shortened. Send the new end instead of the hours.
7. The holder is never told of an extension, a release or a conversion. For a release that is a broken promise without a word.
8. No search by piece or customer, and no read of one hold.
9. Audit rows of extend and release name an order as the target and carry the hold's id, so the audit screen links to nothing.
10. The reason is in the audit only; the list cannot show why a hold is so long.
11. Guests get no warning before the end, though a guest is the one who cannot see it elsewhere.
12. **Found (read, not run):** `status=active` hides a hold whose `expiresAt` has passed and `status=expiring` shows it (`listHoldsForAdmin`, src/services/cart/reservation-admin.service.ts:155-160), but since F-091 a finalised order's hold keeps the draft's old date and is never swept. Such a hold drops out of "active" and sits in "expiring" for as long as the order is unpaid, while it still holds the piece, and extending it is 409 `order_desk.hold_ends_with_order`.

## Operations told here

| Operation                               | Journey | Scenario document                                                                              |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `GET /admin/reservations/`              | J1      | [scenario](../../endpoints/scenarios/admin-reservations/GET_admin_reservations.md)             |
| `POST /admin/reservations/{id}/extend`  | J2      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_extend.md)  |
| `POST /admin/reservations/{id}/release` | J3      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_release.md) |
| `POST /admin/reservations/{id}/convert` | J4      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_convert.md) |
