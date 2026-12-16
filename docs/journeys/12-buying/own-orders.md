# Own orders

After the checkout a buyer wants to know: did it work, where is it, can I stop it. A guest asks the same with two things they remember: the number and the email.

## Who, and what must be true first

- **Customer**: own orders only, in states the workflow shows to customers (a draft at the desk is hidden). Another's and a made-up id are one 404 `order.not_found`.
- **Guest**: one route, `POST /orders/lookup`.
- The `checkout` switch: with it off, buyers lose the sight of old orders too.

## The map

```mermaid
stateDiagram-v2
  [*] --> pending_payment
  pending_payment --> paid: "settlement"
  pending_payment --> cancelled: "buyer, operator, 48 hours"
  paid --> cancelled: "buyer or operator, refund first"
  paid --> refunded: "operator"
  paid --> handed_to_courier
  handed_to_courier --> shipped
  shipped --> out_for_delivery
  out_for_delivery --> delivered
  delivered --> [*]
  cancelled --> [*]
  refunded --> [*]
```

## Journeys

### J1. A customer finds an order and reads it

**Where they are.** "My orders".

1. `GET /me/orders/` (`page`, `pageSize`, newest first) → orders with their lines and money, and the totals of the list.
2. They open one → `GET /me/orders/{id}` → the same shape, one order.
3. The page decides what buttons to show. The answer does not say whether it may be paid, cancelled or returned; the page has to guess from `status`, `paymentStatus`, `paidAt`, `handedOverAt`.

**Result.** The order as it was frozen: what was sold, at what price, where to.

**If, and else.**

| What is different                        | Answer                                          | What the person sees       | What next                                                                    |
| ---------------------------------------- | ----------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| Never bought                             | 200, empty                                      | Empty text                 | Shop                                                                         |
| Past the last page                       | 200, empty                                      | —                          | —                                                                            |
| Page size too large, unknown query field | 400                                             | —                          | —                                                                            |
| Another's id, a draft's id               | 404 `order.not_found`                           | Not found                  | —                                                                            |
| Session ran out                          | 401                                             | Sign-in                    | Back to the same page                                                        |
| Bought as a guest before the account     | Not in the list                                 | "Where is my order?"       | J3; nothing moves a guest order to an account here (_unverified_ for merges) |
| An instance's own state                  | 200, its key in `status`                        | `in_atelier`               | There is no localised name in this answer; the tracker has none for it       |
| The product was deleted                  | 200, the line as sold                           | A line with no link        | —                                                                            |
| The kind's module is off                 | 200, `kindAvailable: false`                     | —                          | —                                                                            |
| Another organisation's storefront        | _unverified_ whether the list is narrowed by it | —                          | —                                                                            |
| Another language                         | Titles as they were sold                        | —                          | —                                                                            |
| Other currency                           | Each order has its own                          | A list with two currencies | Never add them up                                                            |

**What else changes.** Nothing; reads. **Order and time.** Reading right after paying may still say `pending_payment` until the notice arrives. **Can it be taken back.** —

### J2. A customer follows the parcel

1. `GET /me/orders/{id}/tracker` → moments, oldest first, each with a word in the request's language, and the claims on the order with their numbers (raised, received, resolved).
2. The page draws a line with the last one lit.

**If, and else.** Only listed kinds are shown, so an operator's note can never be [src/services/order/order-tracker.service.ts]. An own state of the instance is invisible: the line stands still. A payment abandoned is not shown. The tracking number itself is on the order (`trackingCode`), taken when it was handed over; the carrier's own news arrives through [notices](../13-money/notices-from-outside.md). An unpaid order: one moment.

### J3. A guest looks up an order

**Where they are.** "Where is my order", no account.

1. Number and email → `POST /orders/lookup` (both in the body, so that neither is in an address or a log) → 200 with the order and its tracker.

**If, and else.**

| What is different                            | Answer           | What the person sees                                            | What next                                                                                           |
| -------------------------------------------- | ---------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Wrong number, wrong email, or both           | 404, one answer  | "No order with these"                                           | Check the spelling. They never knew the number: **dead end** before payment, since no mail was sent |
| 11th try in ten minutes                      | 429              | Wait                                                            | —                                                                                                   |
| A customer's order by its email              | 200              | Works signed out too                                            | Whoever knows both reads it                                                                         |
| It is unpaid                                 | 200, with its id | "Pay now" works only with the cart cookie or a matching account | Else **dead end**: [paying](paying-an-order.md)                                                     |
| They want to cancel, return, get the invoice | No such route    | —                                                               | **Dead end**: support, or make an account with the same email (pays, does not list)                 |

### J4. A customer cancels

**Where they are.** The order's page.

1. "Cancel" opens a question. "Yes" → `POST /me/orders/{id}/cancel` with `confirm: true` and perhaps `reason`.
2. Unpaid: holds, slot, held store credit and code uses go back, in one transaction; 200 with the cancelled order.
3. Paid, not handed over: **first** the gateway is asked to refund, then in one transaction the pieces go back on sale, slot freed, marked refunded, store credit returned (unless `wallet_refundable` is off), code uses returned, download rights and the membership ended. 200.
4. `order.cancelled` is sent.

**Result.** `cancelled`, for good. The money is on its way; the pieces can be bought by others at once.

**If, and else.**

| What is different                            | Answer                                                     | What the person sees                            | What next                                                                                                                                                             |
| -------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confirm: false`                             | 422 `order.cancel_must_confirm`                            | —                                               | Ask                                                                                                                                                                   |
| Cancelled already; second press; lost answer | 409 `order.already_cancelled`                              | Error for a done thing                          | Read the order                                                                                                                                                        |
| Refunded                                     | 409 `order.already_refunded`                               | —                                               | —                                                                                                                                                                     |
| With the courier or later                    | 409 `order.already_dispatched`                             | —                                               | Wait for it, then [return](asking-for-a-return.md)                                                                                                                    |
| Completed without being fulfilled            | 409 `order.already_completed`                              | —                                               | —                                                                                                                                                                     |
| The workflow has no way out for a buyer      | 409 `order.cancel_not_available`                           | —                                               | Support                                                                                                                                                               |
| Money arrived while they pressed             | 422 `order.already_paid`                                   | —                                               | Press again: the paid way                                                                                                                                             |
| Another move won                             | 409 `order.state_moved`                                    | —                                               | Read, press again                                                                                                                                                     |
| The gateway refuses the refund               | The gateway's error; order as it was; a failed attempt row | "Could not cancel"                              | Again later; the desk sees the attempt                                                                                                                                |
| The gateway does not answer                  | 5xx; the amount stays claimed, attempt `ERROR`             | Same                                            | A second press finds nothing left to refund and cancels; the desk must find out whether the money went ([refund attempts, 11-order-desk](../11-order-desk/README.md)) |
| The refund went, the transaction failed      | 5xx or 409; refunded, still `paid`                         | Not cancelled                                   | Again: nothing left to refund, cancels                                                                                                                                |
| Paid by transfer                             | 200, `REFUNDED`                                            | "Refunded" though a person must send it by hand | The desk                                                                                                                                                              |
| A deposit was taken                          | 200, unpaid way: **no refund**                             | Cancelled                                       | Support. See [paying](paying-an-order.md), Seen as a product, 2                                                                                                       |
| A digital line was already downloaded        | 200, refunded                                              | —                                               | —                                                                                                                                                                     |
| Refunded in part before by the desk          | Only what is left                                          | —                                               | —                                                                                                                                                                     |

**What else changes.** The invoice stays and, on this path, no credit note is issued (_checked_: `cancel_paid` has no such effect; whether the desk issues one is 11-order-desk). Waitlists hear of the free piece. Reports change. An order event names the customer as the actor.

**Order and time.** The refund is before the state, so that a piece is never back on sale while the buyer is still charged.

**Can it be taken back.** No. Buy again, if the piece is still there.

## Seen as a product

1. **Cancelling an order whose hold lapsed frees another buyer's hold.** checked by reading. **Found:** `src/services/order/workflow/effects.ts:260` calls `releaseProduct` with the piece alone; `src/repositories/cart/reservation.repository.ts:214` releases any `ACTIVE` hold on it and puts the unit in stock, under a buyer who is paying. A function that names the order exists (`releaseOrderReservationForProduct`, `:574`). The 48-hour sweep takes the same way.
2. **An operator's words and ids reach the buyer, and a guest by lookup.** checked. **Found:** `src/models/order/order.mappers.ts:123` removes only `events`; `src/models/order/order.schemas.ts:181-206` declare `createdByAdminId`, `manualDiscountReason`, `priceLockedBy`, `referrerUserId`, `suppressionReason`, `closedByAdminId`, and a line's `overrideReason`, in the customer's component, whose own comment says they have to be removed deliberately.
3. **Amounts in messages are wrong for currencies without two decimals.** checked. **Found:** `src/services/order/workflow/effects.ts:734` and `:783` divide by 100.
4. "May I cancel, pay, return" belongs in the answer; every client re-derives it.
5. A state's name in the buyer's language is missing.
6. No mail at order time: a guest who lost the page has no number to look up with.
7. Guests have no cancel and no withdrawal.
8. "Refunded" for a transfer is a promise, not a fact.
9. No search, no filter, no export of own orders; no "buy again".

## Operations told here

| Operation                     | Journey | Scenario document                                                                           |
| ----------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `GET /me/orders/`             | J1      | [GET_me_orders.md](../../endpoints/scenarios/orders/GET_me_orders.md)                       |
| `GET /me/orders/{id}`         | J1      | [GET_me_orders_id.md](../../endpoints/scenarios/orders/GET_me_orders_id.md)                 |
| `GET /me/orders/{id}/tracker` | J2      | [GET_me_orders_id_tracker.md](../../endpoints/scenarios/orders/GET_me_orders_id_tracker.md) |
| `POST /orders/lookup`         | J3      | [POST_orders_lookup.md](../../endpoints/scenarios/orders/POST_orders_lookup.md)             |
| `POST /me/orders/{id}/cancel` | J4      | [POST_me_orders_id_cancel.md](../../endpoints/scenarios/orders/POST_me_orders_id_cancel.md) |
