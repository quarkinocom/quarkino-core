# Holds

A one-of-one piece can be in one basket at a time. A hold is that claim, with an end. This is the desk's window on all of them: whose, until when, and the three things staff may do, lengthen it, take it away, or turn it into a sale.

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
  ACTIVE --> RELEASED : time over, sweep every 5 minutes
  ACTIVE --> ACTIVE : convert, now belongs to a draft
  ACTIVE --> CONSUMED : sold
```

## Journeys

### J1. An operator looks who has the piece

**Where they are.** "Holds".

1. `GET /admin/reservations/?status=active` → each with its piece, its holder kind (customer, guest, draft, orphaned), since when, until when, how many extensions, and `remainingSeconds` counted by the server, so that a wrong clock in the browser does not lie.
2. Sorted by end or by beginning. `status=expiring` means "its time has passed and the sweep has not come", at most some five minutes.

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

1. `POST /admin/reservations/{id}/extend` `{hours: 24, reason}` → 200 with the new end and whether a bound was overridden. The hours are **added to the present end**.

**Result.** Later end, one more extension counted.

**If, and else.**

| What is different                  | Answer                                                      | What the person sees | What next                   |
| ---------------------------------- | ----------------------------------------------------------- | -------------------- | --------------------------- |
| No reason / spaces                 | 400 / 422 `order_desk.reason_required`                      | —                    | —                           |
| Hours 0 or over 8 760              | 400                                                         | —                    | —                           |
| Over 72, or over 336 in all        | 422 `order_desk.hold_extension_over_bound` with both bounds | —                    | Fewer hours, or a colleague |
| The same, with the discounts power | 200, `overridden: true`                                     | —                    | —                           |
| Its time has just passed           | 409 `order_desk.hold_already_expired`                       | —                    | Draft it, if still free     |
| Sold, released                     | 409 `order_desk.hold_not_active`                            | —                    | —                           |
| Unknown or foreign                 | 404 `order_desk.hold_not_found`                             | —                    | —                           |
| Second click, lost network         | 200 again: **48 hours**                                     | A later end          | It cannot be shortened      |
| It belongs to a draft              | 200, the draft's own end stays                              | —                    | The draft dies first        |

**What else changes.** Audit `HoldExtended` with the reason; the row has only the count. The holder is not told, and will be warned 6 hours before the new end if they have an address (_unverified_ whether a second warning is sent).

**Order and time.** The sweep and the extension in one second: the sweep may win, and then the extension writes a later end on a row it read as active (the update has no condition, src/services/cart/reservation-admin.service.ts:314). **Can it be taken back.** Only by releasing.

### J3. The piece is needed now

1. `POST /admin/reservations/{id}/release` `{reason}` → 200; the piece is free at once.

**Where they are.** One active hold. **Result.** `RELEASED`; somebody on the waiting list may be told; whoever had it **is not**.

**If, and else.**

| What is different                         | Answer                                 | What the person sees                              | What next                   |
| ----------------------------------------- | -------------------------------------- | ------------------------------------------------- | --------------------------- |
| No reason                                 | 400 / 422 `order_desk.reason_required` | —                                                 | —                           |
| Gone, second click                        | 409 `order_desk.hold_not_active`       | —                                                 | —                           |
| It is a colleague's draft                 | 200                                    | The draft still has the line and does not hold it | Their finalise will say 200 |
| It is an **unpaid order's**               | 200                                    | Nothing warns; that customer can still pay        | Two buyers                  |
| The customer is at the payment page       | 200                                    | Their payment may arrive for a piece that is gone | Refund                      |
| A product without variants, several holds | All active holds of the product go     | One row was pressed                               | Seen as a product 2         |

**What else changes.** Audit `HoldReleased`, unmet-demand report. The shopper's cart still lists the piece; the next step there refuses. **Order and time.** Release and checkout at once: the availability decides. **Can it be taken back.** No; hold it again by a draft, if still free.

### J4. A shopper phones: "I have it in my basket, take my order"

**Where they are.** The hold of that customer, and a draft opened for them ([starting a draft](starting-a-draft.md)).

1. `POST /admin/reservations/{id}/convert` with the draft's id and `If-Match: <draft version>` → 200 with the draft. The hold **moves**: it is never free in between. The price is today's, not the basket's. If the hold ends before the draft, the draft's end is shortened to it.

**Result.** The piece is on the draft; the basket lists it still and no longer holds it.

**If, and else.**

| What is different                               | Answer                                                                               | What the person sees                    | What next                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------- | ---------------------------------------------- |
| Draft changed                                   | 409 `order_desk.version_stale`                                                       | —                                       | Read                                           |
| Not a draft any more                            | 409 `order_desk.not_a_draft`                                                         | —                                       | —                                              |
| Hold unknown / not active / over                | 404 `order_desk.hold_not_found` / 409 `hold_not_active` / 409 `hold_already_expired` | The draft's version moved               | Read                                           |
| The piece is already on this draft              | 409 `order_desk.piece_already_on_draft`                                              | —                                       | —                                              |
| No longer sellable                              | 422 `order_desk.piece_not_sellable`                                                  | —                                       | —                                              |
| Hold of **another draft** or of an unpaid order | 200                                                                                  | The other keeps a line it does not hold | Seen as a product 1                            |
| Draft for another person than the holder        | 200                                                                                  | Nothing compares                        | —                                              |
| Second click                                    | 409 stale                                                                            | Done                                    | —                                              |
| Hold with 20 minutes left                       | 200                                                                                  | The draft now has 20 minutes            | Extend before; the draft's end does not follow |

**What else changes.** Audit `HoldConverted`; draft amounts. The customer is not told.

**Order and time.** Two operators converting one hold: one 200, one 409. **Can it be taken back.** Remove the line; the piece goes to the shelf, not back to the basket.

## Seen as a product

1. **Found (checked):** converting does not ask whose the hold is (src/services/order/order-desk.service.ts:2094-2103): one draft can take another draft's or an unpaid order's piece, which then finalises or is paid all the same.
2. **Found (checked):** release goes by piece, not by hold: `releaseProduct` ends every active hold that matches (src/services/cart/reservation-admin.service.ts:342, src/repositories/cart/reservation.repository.ts:214), and when the hold names no unit, all units of the product match (line 137).
3. **Found (checked):** the extension's write has no condition on the status (src/services/cart/reservation-admin.service.ts:314), so it can write on a hold that was released in between.
4. **Found (checked):** after a conversion the recompute is not undone when it fails (src/services/order/order-desk.service.ts:2157), unlike the other line changes: a refusal comes back and the piece has moved.
5. Extension is not idempotent and cannot be shortened. Send the new end instead of the hours.
6. The holder is never told of an extension, a release or a conversion. For a release that is a broken promise without a word.
7. No search by piece or customer, and no read of one hold.
8. Audit rows of extend and release name an order as the target and carry the hold's id, so the audit screen links to nothing.
9. The reason is in the audit only; the list cannot show why a hold is so long.
10. Guests get no warning before the end, though a guest is the one who cannot see it elsewhere.

## Operations told here

| Operation                               | Journey | Scenario document                                                                              |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `GET /admin/reservations/`              | J1      | [scenario](../../endpoints/scenarios/admin-reservations/GET_admin_reservations.md)             |
| `POST /admin/reservations/{id}/extend`  | J2      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_extend.md)  |
| `POST /admin/reservations/{id}/release` | J3      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_release.md) |
| `POST /admin/reservations/{id}/convert` | J4      | [scenario](../../endpoints/scenarios/admin-reservations/POST_admin_reservations_id_convert.md) |
