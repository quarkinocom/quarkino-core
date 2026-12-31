# Own orders

After the checkout a buyer wants to know: did it work, where is it, can I stop it. A guest asks the same with two things they remember: the number and the email.

## Who, and what must be true first

- **Customer**: own orders only, in states the workflow shows to customers (a draft at the desk is hidden). Another's and a made-up id are one 404 `order.not_found`.
- **Guest**: two routes, `POST /orders/lookup` by email and `POST /orders/lookup/phone` by the delivery phone.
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

1. `GET /me/orders/` (`page`, `pageSize`, newest first) → orders with their lines and money, and the totals of the list. Each order is cut to the customer's allow-list (`src/models/order/customer-order.fields.ts`): no operator ids, no operators' reasons, and `agreedTerms`, the terms version it was placed under or null.
2. They open one → `GET /me/orders/{id}` → the same shape, one order.
   Each order also carries what the page draws without another call: `statusCategory` (the
   workflow's group of the state: `PENDING`, `PROCESSING`, `COMPLETED`, `CANCELLED`, `REFUNDED`,
   for the tab and the colour) and `statusLabel` (the state's name in the reader's language, an
   operator's translation first); `lastPayment` (the latest attempt: id, status, tracking code,
   method, when it failed or was cancelled; null before any; and `failure`, why it ended without
   paying, null while it is open or once it is paid: `reasonKey` is `declined`, `abandoned` (the
   payer), `expired`, `no_answer` (the bank could not be reached, a person checks), `under_review`
   (money may have moved and paid nothing: the page must not offer to pay again), `refused_by_shop`
   (a receipt, with the operator's words to the payer in `rejectionReason`), `not_started` or
   `withdrawn` (the shop closed it), and `reason` its sentence in the reader's language, never the
   gateway's own code or text); `deliverySlot` (the booked date and
   band, null without one); `refunds` (the money that went back, oldest first, `[]` when none: the
   amount, currency, date, `pending` or `succeeded`, and where it went: the wallet, the way the
   money came in (`original_method`), or another way a person gave it back by hand
   (`other_method`), each of the last two with the key and name of the way that refund itself went,
   never the order's latest payment; a refund the gateway refused is not listed, and nothing the
   gateway or an operator wrote about it is). `lastPayment` is money that came in, never a return. Each line carries `lineTotalCents` (the agreed price where there is one,
   else the unit price, times the quantity), `variant` (the unit and its option values, null for a
   product without variants), and `slug` and `image` (with an address for each size in `variants`) as the product is today, null once it is gone
   or unpublished. `invoiceNumber` says whether the invoice can be opened: it is set exactly when
   `GET /me/orders/{id}/invoice` answers 200 (paid, and the invoice issued) and null until then, so a
   page shows the invoice's link by it and not by the order's state, whose issuing move is the shop's
   workflow's to choose.
3. The history in tabs: `GET /me/orders/?category=PENDING` (or `PROCESSING`, `COMPLETED`,
   `CANCELLED`, `REFUNDED`, comma-separated for a tab of several), and the badge on each tab from
   `GET /me/orders/counts` (one count per group, zero included, and `total`). A shop's own state is
   in the group it was given.
4. "Buy again" → `POST /me/orders/{id}/reorder` → 200 with the basket, `added[]` and `skipped[]`: each line went through the checks an add of it makes, at today's price; a refused one is skipped with that add's key (`cart.piece_no_longer_available`, `cart.max_per_order`, `cart.piece_already_in_cart`, …) and the rest still went in. The gift packaging line is left out silently: the wrapping is chosen again on the basket.
5. The page decides what buttons to show. The answer does not say whether it may be paid, cancelled or returned; the page has to guess from `status`, `paymentStatus`, `paidAt`, `handedOverAt`.

**Result.** The order as it was frozen: what was sold, at what price, where to.

**If, and else.**

| What is different                        | Answer                                                                             | What the person sees           | What next                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| Never bought                             | 200, empty                                                                         | Empty text                     | Shop                                                                         |
| Past the last page                       | 200, empty                                                                         | —                              | —                                                                            |
| Page size too large, unknown query field | 400                                                                                | —                              | —                                                                            |
| Another's id, a draft's id               | 404 `order.not_found`                                                              | Not found                      | —                                                                            |
| Session ran out                          | 401                                                                                | Sign-in                        | Back to the same page                                                        |
| Bought as a guest before the account     | Not in the list                                                                    | "Where is my order?"           | J3; nothing moves a guest order to an account here (_unverified_ for merges) |
| An instance's own state                  | 200, its key in `status`, its group in `statusCategory`, its name in `statusLabel` | `in_atelier`, "In the atelier" | The name is the operator's translation, else the base name                   |
| The product was deleted or unpublished   | 200, the line as sold; `slug` and `image` null                                     | A line with no link            | —                                                                            |
| The kind's module is off                 | 200, `kindAvailable: false`                                                        | —                              | —                                                                            |
| Another organisation's storefront        | _unverified_ whether the list is narrowed by it                                    | —                              | —                                                                            |
| Another language                         | Titles as they were sold                                                           | —                              | —                                                                            |
| Other currency                           | Each order has its own                                                             | A list with two currencies     | Never add them up                                                            |

**What else changes.** Nothing; reads. **Order and time.** Reading right after paying may still say `pending_payment` until the notice arrives. **Can it be taken back.** —

### J2. A customer follows the parcel

1. `GET /me/orders/{id}/tracker` → moments, oldest first, each with a word in the request's language, and the claims on the order with their numbers (raised, received, resolved).
2. The page draws a line with the last one lit.

**If, and else.** Only listed kinds are shown, so an operator's note can never be [src/services/order/order-tracker.service.ts]. An own state of the instance is invisible: the line stands still. A payment abandoned is not shown. The tracking number itself is on the order (`trackingCode`), taken when it was handed over; the carrier's own news arrives through [notices](../13-money/notices-from-outside.md). An unpaid order: one moment.

### J3. A guest looks up an order

**Where they are.** "Where is my order", no account.

1. Number and email → `POST /orders/lookup` (the number is eight digits unless the shop keeps the older form, and is taken with spaces around it and in Persian or Arabic digits; both in the body, so that neither is in an address or a log) → 200 with the order and its tracker, its `refunds` included as in J1.
2. Or number and phone → `POST /orders/lookup/phone`, for a buyer who signs in by phone and never reads an email. The phone is the one the order was placed with, or the one on its delivery address (#68), written any way a person writes it: with its country code, `00`, spaces, Persian or Arabic digits, or the national form where the shop has a default calling code. A phone proves less than an email (it is on the parcel label, beside a number that runs in sequence), so it is answered less: `PhoneProofOrder`, the status, the shipping and delivery fields and the lines' titles, quantities and pictures, with the tracker. No address, no email, no price or total, no refund, no invoice, no payment, no code or credit used.
3. The two routes share ten tries per address per ten minutes. Beside that, each phone has ten failed tries per hour and each email thirty, from any address. Past them every try with that phone or email is the same 404 as a miss, the right pair included, until the hour ends; a right pair costs nothing. A spent budget reads as "not found", so the storefront offers the other form, or signing in, on any not-found: a buyer whose phone is being tried looks the order up by its email instead, and the other way round.

**If, and else.**

| What is different                                                        | Answer               | What the person sees                                             | What next                                                                                           |
| ------------------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Wrong number, wrong email, or both                                       | 404, one answer      | "No order with these"                                            | Check the spelling. They never knew the number: **dead end** before payment, since no mail was sent |
| Wrong phone, a phone with no orders, or a pickup placed with an email    | 404, the same answer | "No order with these": nothing says whether the phone has orders | Try the email                                                                                       |
| The phone's ten, or the email's thirty, failed tries this hour are spent | 404, the same answer | "No order with these", even for the right pair                   | The other form, or signing in; or wait out the hour                                                 |
| A phone at the email route, an email at the phone route, or no proof     | 400                  | The form asks for its own field                                  | —                                                                                                   |
| 11th try in ten minutes, across the two routes                           | 429                  | Wait                                                             | —                                                                                                   |
| A customer's order by its email                                          | 200                  | Works signed out too                                             | Whoever knows both reads it                                                                         |
| It is unpaid                                                             | 200, with its id     | "Pay now" works only with the cart cookie or a matching account  | Else **dead end**: [paying](paying-an-order.md)                                                     |
| They want to cancel, return, get the invoice                             | No such route        | —                                                                | **Dead end**: support, or make an account with the same email (pays, does not list)                 |

### J3b. A guest order placed with a phone joins the account

**Where they are.** Signed in with the phone they bought with as a guest (`checkout_guest_contact`, [checkout](checkout.md) J2). An order placed with an email joins by itself once the address is proved; one placed with a phone does not, because numbers are given out again and the next holder of a number must not open the last one's orders.

1. "Add an order I placed as a guest" → the order number, typed as in J3 → `POST /me/orders/attach` → 200 with the order, now in the list.

**If, and else.** One 404 `order.not_found` for every miss: no such order, another phone, a phone that is only on the delivery address, an order somebody has, an account whose phone is not confirmed, a draft. A miss spends one of the phone's ten failed tries an hour, the same ten as `POST /orders/lookup/phone`; past them the right number is a 404 too. The 11th try in ten minutes from one address is 429. Sent again for an order already theirs: 200, the same answer.

**Can it be taken back.** No: an order that has an owner is never moved.

### J4. A customer cancels

**Where they are.** The order's page.

1. "Cancel" opens a question. "Yes" → `POST /me/orders/{id}/cancel` with `confirm: true` and perhaps `reason`.
2. Unpaid: holds, slot, held store credit and code uses go back, in one transaction; 200 with the cancelled order.
3. Paid, not handed over: **first** the gateway is asked to refund, then in one transaction the pieces go back on sale, slot freed, marked refunded, store credit returned (unless `wallet_refundable` is off), code uses returned, download rights and the membership ended. 200.
4. `order.cancelled` is sent.

**Result.** `cancelled`, for good. The money is on its way; the pieces can be bought by others at once.

An unpaid order is also cancelled when its buyer checks the same basket out again ([checkout](checkout.md)): reason `superseded`, by the system, with no `order.cancelled` email. The list shows it as cancelled beside the order that replaced it, with `cancellation: {by: "system", reasonKey: "superseded"}`.

**Who cancelled, and why.** A cancelled order carries `cancellation`: `by` (`customer`, `shop` or `system`), `at`, `reasonKey` and `reason`, its sentence in the reader's language. The reason is a ready one from a catalogue (`customer_request`, `out_of_stock`, `payment_not_received`, `superseded`, `shop_decision`): an operator names one with `cancellationReasonKey` when cancelling, and without one it is read from who cancelled and how. The catalogue is fixed in code and a shop cannot add to it: a cause that fits none of them is `shop_decision`, and a page can rely on knowing every key. What the operator typed as `reason` is their note and never reaches the customer; nor are the customer's own words echoed back as the reason. Refunds are not listed on it yet.

A guest's unpaid order becomes the account's when the guest signs in from the same browser (#277): the sign-in's merge claims the orders its basket's token proves are theirs, unpaid or part paid and still pending, on the same storefront. It is then in this list, with a `claimed_by_account` entry on its timeline. A paid guest order is not moved.

**If, and else.**

| What is different                                      | Answer                                                                            | What the person sees                         | What next                                                                                                                                                                                                                                                     |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confirm: false`                                       | 422 `order.cancel_must_confirm`                                                   | —                                            | Ask                                                                                                                                                                                                                                                           |
| Cancelled already; second press; lost answer           | 409 `order.already_cancelled`                                                     | Error for a done thing                       | Read the order                                                                                                                                                                                                                                                |
| Refunded                                               | 409 `order.already_refunded`                                                      | —                                            | —                                                                                                                                                                                                                                                             |
| With the courier or later                              | 409 `order.already_dispatched`                                                    | —                                            | Wait for it, then [return](asking-for-a-return.md)                                                                                                                                                                                                            |
| Completed without being fulfilled                      | 409 `order.already_completed`                                                     | —                                            | —                                                                                                                                                                                                                                                             |
| The workflow has no way out for a buyer                | 409 `order.cancel_not_available`                                                  | —                                            | Support                                                                                                                                                                                                                                                       |
| Money arrived while they pressed                       | 422 `order.already_paid`                                                          | —                                            | Press again: the paid way                                                                                                                                                                                                                                     |
| Another move won                                       | 409 `order.state_moved`                                                           | —                                            | Read, press again                                                                                                                                                                                                                                             |
| The gateway refuses the refund                         | The gateway's error; order as it was; a failed attempt row                        | "Could not cancel"                           | Again later; the desk sees the attempt                                                                                                                                                                                                                        |
| The gateway does not answer                            | 5xx; the amount stays claimed, attempt `ERROR`                                    | Same                                         | A second press is 409 `refund_resolution.attempt_unanswered` (or `attempt_in_flight` while the first may still be answered) and cancels nothing; the desk must find out whether the money went ([refund attempts, 11-order-desk](../11-order-desk/README.md)) |
| The refund went, the transaction failed                | 5xx or 409; refunded, still `paid`                                                | Not cancelled                                | Again: nothing left to refund, cancels                                                                                                                                                                                                                        |
| Paid by transfer, or at a gateway with no refund (#79) | 200, cancelled and still `PAID`; `REFUNDED` once the desk has recorded the return | Cancelled; the refund shows when it was sent | The desk                                                                                                                                                                                                                                                      |
| A deposit was taken                                    | 422 `order.cancel_deposit_held`; nothing changes (F-104)                          | "Could not cancel"                           | Support: the desk refunds the deposit first. See [paying](paying-an-order.md)                                                                                                                                                                                 |
| A transfer receipt is waiting for an operator          | 422 `order.cancel_receipt_waiting`; nothing changes                               | "Could not cancel"                           | Wait for the operator's decision, or support                                                                                                                                                                                                                  |
| A digital line was already downloaded                  | 200, refunded                                                                     | —                                            | —                                                                                                                                                                                                                                                             |
| Refunded in part before by the desk                    | Only what is left                                                                 | —                                            | —                                                                                                                                                                                                                                                             |

**What else changes.** The invoice stays and, on this path, no credit note is issued (_checked_: `cancel_paid` has no such effect; whether the desk issues one is 11-order-desk). Waitlists hear of the free piece. Reports change. An order event names the customer as the actor.

**Order and time.** The refund is before the state, so that a piece is never back on sale while the buyer is still charged.

**Can it be taken back.** No. Buy again, if the piece is still there.

## Seen as a product

1. **Fixed (F-090):** `effect.release_reservations` calls `releaseOrderReservations(orderId)`, which releases only the holds that belong to this order (`src/services/order/workflow/effects.ts`, `src/repositories/cart/reservation.repository.ts`).
2. **Fixed (F-065):** `toCustomerOrderDTO` in `src/models/order/order.mappers.ts` picks fields from an allow-list (`CUSTOMER_ORDER_FIELDS`, `CUSTOMER_ORDER_LINE_FIELDS`, in `src/models/order/customer-order.fields.ts`), so operator ids and written reasons are not returned to the buyer or a guest.
3. **Fixed (F-518):** amounts in messages (`formattedTotal`, `formattedRefund`) are written in the currency's own decimals; a currency the shop does not list keeps two (`formatAmountForMessage`, `src/services/order/workflow/effects.ts`).
4. "May I cancel, pay, return" belongs in the answer; every client re-derives it.
5. **Fixed:** a state's name in the buyer's language is `statusLabel`, and its group is `statusCategory`.
6. **Fixed (#69):** `order.placed` says the number at order time, by email, text and inbox, once an operator routes it. Every route is seeded off; until one is on, a guest who lost the page has no number to look up with.
7. Guests have no cancel and no withdrawal.
8. "Refunded" for a transfer is a promise, not a fact.
9. No search, no export of own orders. **Fixed:** "buy again" is `POST /me/orders/{id}/reorder`. **Fixed:** the list filters by state group (`category`), and `GET /me/orders/counts` counts each.

## Operations told here

| Operation                      | Journey | Scenario document                                                                             |
| ------------------------------ | ------- | --------------------------------------------------------------------------------------------- |
| `GET /me/orders/`              | J1      | [GET_me_orders.md](../../endpoints/scenarios/orders/GET_me_orders.md)                         |
| `POST /me/orders/{id}/reorder` | J1      | [POST_me_orders_id_reorder.md](../../endpoints/scenarios/orders/POST_me_orders_id_reorder.md) |
| `GET /me/orders/counts`        | J1      | [GET_me_orders_counts.md](../../endpoints/scenarios/orders/GET_me_orders_counts.md)           |
| `GET /me/orders/{id}`          | J1      | [GET_me_orders_id.md](../../endpoints/scenarios/orders/GET_me_orders_id.md)                   |
| `GET /me/orders/{id}/tracker`  | J2      | [GET_me_orders_id_tracker.md](../../endpoints/scenarios/orders/GET_me_orders_id_tracker.md)   |
| `POST /orders/lookup`          | J3      | [POST_orders_lookup.md](../../endpoints/scenarios/orders/POST_orders_lookup.md)               |
| `POST /orders/lookup/phone`    | J3      | [POST_orders_lookup_phone.md](../../endpoints/scenarios/orders/POST_orders_lookup_phone.md)   |
| `POST /me/orders/attach`       | J3b     | [POST_me_orders_attach.md](../../endpoints/scenarios/orders/POST_me_orders_attach.md)         |
| `POST /me/orders/{id}/cancel`  | J4      | [POST_me_orders_id_cancel.md](../../endpoints/scenarios/orders/POST_me_orders_id_cancel.md)   |
