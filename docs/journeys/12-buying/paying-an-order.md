# Paying an order

An order that waits for money is paid by card in the page, at a gateway's own page, by the bearer of a payment link, or by a transfer that a person checks. One settlement stands behind all four ([money](../13-money/README.md)); this file tells the order's own doors.

## Who, and what must be true first

- **The order's owner**, or **the guest** whose `cart_token` cookie made it, or anybody signed in whose account email equals a guest order's email [src/services/checkout/order-access.ts]. Everybody else gets 404 `order.not_found`.
- **The bearer of a payment link**, who needs nothing else.
- The `checkout` switch. The order's state is of the pending kind and its payment `PENDING` or `PARTIALLY_PAID`; else 409 `checkout.order_not_payable`.
- For the card: the default provider works and takes the currency. For a transfer: an offline [method](../13-money/payment-methods.md), enabled, with its provider present.
- What is due: total, less store credit, less what the desk received.

## The map

```mermaid
stateDiagram-v2
  [*] --> Waiting: "order made"
  Waiting --> Attempt: "pay, or pay link"
  Attempt --> Attempt: "card declined, same form"
  Attempt --> Waiting: "cancelled or failed at the gateway"
  Attempt --> Paid: "gateway confirms"
  Waiting --> Transfer: "offline payment started"
  Transfer --> Claimed: "receipt handed in"
  Claimed --> Paid: "operator confirms"
  Claimed --> Refused: "operator refuses"
  Transfer --> Waiting: "48 hours do not stop for this"
  Refused --> DeadEnd: "a second transfer is refused"
  Waiting --> Cancelled: "buyer, operator or 48 hours"
  Claimed --> Cancelled: "48 hours, receipt or not"
  Paid --> [*]
  Cancelled --> [*]
  DeadEnd --> Attempt: "card still works"
```

## Journeys

### J1. A buyer pays by card, in the page or at the gateway

**Where they are.** Just after [the checkout](checkout.md), or "Pay now" on an unpaid order.

1. `POST /checkout/{orderId}/pay`, with no body, or `{storeCard: true}` to keep the card for a membership's renewal.
2. The server starts an attempt with the default provider: 200 with `clientSecret` and `publishableKey` (card form in the page), or both empty and a `redirectUrl` (leave for it).
3. Card form: they confirm; the bank may ask its question; the page waits. The gateway's notice settles the order.
4. Redirect: they pay there; the gateway sends the browser back. To `GET /checkout/return/{providerKey}` if that is the address the provider was given → 200 `{"status": "confirmed"}`; or to the payments' own return, which sends the browser on to a page ([paying for a record](../13-money/paying-for-a-record.md)).
5. The page reads the order ([own orders](own-orders.md)) until it is paid. That read is the truth.

**Result.** `paid`: in one transaction the wallet hold is taken, the payment marked, the pieces sold, the waitlist told that this buyer bought, code uses confirmed, the invoice issued, a membership begun. After it: `order.confirmation` to the buyer, `order.paid.ops` to operators, download rights, the kept card [src/services/order/workflow/default-workflow.ts:183].

**If, and else.**

| What is different                                                                                 | Answer                                                                         | What the person sees                                   | What next                                                                         |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Paid already, cancelled, or nothing due                                                           | 409 `checkout.order_not_payable`                                               | Three different truths in one sentence                 | Read the order                                                                    |
| Not theirs; the guest's cookie is gone (cleared, or cleared by signing in, which merges the cart) | 404 `order.not_found`                                                          | "No such order"                                        | Sign in with the same email; else a payment link from the shop; else **dead end** |
| Provider does not take the currency                                                               | 409 `payment_gateway.currency_not_supported`                                   | Cannot pay                                             | A transfer, if offered; else **dead end**                                         |
| The default provider is not set up                                                                | 503 `payment.provider_unknown` (_unverified_ which of the two providers' keys) | Cannot pay                                             | As above                                                                          |
| Second press, reload, other device (card)                                                         | 200, the same attempt's secret                                                 | The form again                                         | `storeCard` of the second press is ignored                                        |
| The same at a redirect gateway                                                                    | 200, a new attempt, a new page                                                 | Two pages may be open                                  | If both are paid, the second is kept, flagged, and an operator told               |
| Card declined                                                                                     | The attempt stays; event `payment_failed`                                      | The form says so                                       | Another card                                                                      |
| Cancelled at the gateway                                                                          | Event `payment_abandoned`; the order is free for a new attempt                 | `cancelled`                                            | Pay again                                                                         |
| They close the tab                                                                                | Nothing                                                                        | Unpaid order                                           | "Pay now" later                                                                   |
| The desk took a deposit after the attempt began                                                   | 200, the old attempt is resumed with its old amount                            | Asked for the whole                                    | _unverified_ at the gateway; see Seen as a product, 6                             |
| The order was cancelled between the press and the money                                           | Attempt confirmed, flagged, operators told                                     | "Failed" or a cancelled order, and money gone          | Support refunds                                                                   |
| The piece was sold to another while they paid                                                     | Paid                                                                           | "Thank you"                                            | Seen as a product, 1                                                              |
| Return address opened twice, or with nonsense                                                     | 200, same status; unknown reference reads `cancelled`                          | —                                                      | —                                                                                 |
| Return for an unknown provider                                                                    | 404 `payment.provider_unknown`                                                 | Bare JSON                                              | **Dead end**                                                                      |
| Any return here                                                                                   | 200 JSON                                                                       | A line of JSON in the browser                          | **Dead end** unless the storefront stands in front of this address                |
| The session ended while at the bank                                                               | The return needs none                                                          | —                                                      | Sign in to read the order                                                         |
| More than 20 presses a minute                                                                     | 429                                                                            | Wait                                                   | —                                                                                 |
| Settlement could not write an invoice                                                             | Paid; a log line                                                               | No invoice later than now: see [invoices](invoices.md) | —                                                                                 |

**What else changes.** Payment attempts and their notices: 13-money. Events on the order. Mail in the order's language; none when the order is marked silent. A module's own kinds of line are delivered after the commit, and a failure there is logged, not undone.

**Order and time.** Notice and return race; whichever is second finds it done. An order is settled once; a second confirmation is money that bought nothing and is flagged.

**Can it be taken back.** Before dispatch: cancel ([own orders](own-orders.md)), which refunds.

### J2. Somebody pays from a link the shop sent

**Where they are.** A message with an address the storefront owns, the token in it. The operator made it (11-order-desk); it lives 72 hours and is bound to the sum that was due then.

1. The page sends `POST /checkout/pay-link` with `token` → 200 with `orderNumber`, `amountCents`, `currency`, `clientSecret`, `publishableKey`. No session, no cookie, no names.
2. They pay in the card form.

**If, and else.**

| What is different                              | Answer                                               | What the person sees       | What next                                         |
| ---------------------------------------------- | ---------------------------------------------------- | -------------------------- | ------------------------------------------------- |
| Wrong, expired, revoked, sum moved, order paid | 404 `payment_link.unusable`, one answer              | "This link does not work"  | Ask the shop. The reason is only in the audit log |
| The order was cancelled                        | 409 `checkout.order_not_payable`: not the one answer | A different refusal        | Seen as a product, 5                              |
| The default provider is a redirect one         | 200 with empty secrets and no address                | A page with nothing to do  | **Dead end**: Seen as a product, 4                |
| Opened twice                                   | 200 again; counted                                   | Same                       | Links are not single use                          |
| Forwarded to somebody                          | 200                                                  | They may pay; nothing else | —                                                 |
| Over 30 in ten minutes                         | 429                                                  | Wait                       | —                                                 |

**What else changes.** An audit row `PaymentLinkUsed` for each use, good or refused. **Can it be taken back.** The operator revokes the link.

### J3. A buyer pays by bank transfer

**Where they are.** They chose an offline way from [the list](checkout.md).

1. `POST /checkout/{orderId}/offline-payment` with `paymentMethodKey` → 201 with `transactionId`, `trackingCode`, `amountMinor`, `currencyCode`, `instructions` (the method's text, in the one language it was written in).
2. They transfer, days later, with the tracking code as the reference.
3. They choose a photo or a PDF: `POST /checkout/{orderId}/offline-payment/receipt/upload` (multipart, field `file`, up to 10 MB) → an asset id. It is private and good for this order, this sender and one use.
4. `POST /checkout/{orderId}/offline-payment/receipt` with `reference` (up to 200) or `receiptAssetId` or both → 200 `CLAIMED`.
5. An operator decides in [payment review](../13-money/payment-review.md). Confirmed: the order is paid as in J1.

**Result.** The attempt waits for a person. The order does not know it: it is still waiting for payment, and its 48 hours run.

**If, and else.**

| What is different                                             | Answer                                                        | What the person sees                     | What next                                                                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Method gone or off                                            | 404 `payment.method_not_found`                                | —                                        | Reload the ways                                                                                                                                                   |
| An online method's key                                        | 422 `payment.method_not_offline`                              | —                                        | J1                                                                                                                                                                |
| Its provider is missing                                       | 422 `payment.provider_unknown`                                | —                                        | Another way                                                                                                                                                       |
| Method does not list the currency                             | 422 `payments.currency_not_supported`                         | —                                        | Another way                                                                                                                                                       |
| Pressed again                                                 | 201, the same attempt                                         | Same code                                | —                                                                                                                                                                 |
| Another offline method chosen second                          | 201, the **first** attempt with the **second's** instructions | Pay into account B under an attempt of A | Seen as a product, 3                                                                                                                                              |
| Neither reference nor file                                    | 422 `payment.receipt_required`                                | Error                                    | One of them                                                                                                                                                       |
| Receipt before the start, or a card attempt is the latest one | 404 `payment.transaction_not_found`                           | "No such payment"                        | Start J3; if it was started before the card attempt, the start answers but the receipt still looks at the latest: **dead end** _(the latest is the card's)_       |
| Already decided                                               | 409 `payment.not_claimable`                                   | —                                        | Read the order                                                                                                                                                    |
| Not this order's file, another person's, used                 | 422, one message                                              | "Receipt not found"                      | Upload again                                                                                                                                                      |
| Uploaded as a guest, then signed in                           | 422, as above                                                 | —                                        | Upload again                                                                                                                                                      |
| No file                                                       | 400 `media.file_required`                                     | —                                        | —                                                                                                                                                                 |
| Over 10 MB; not an image or PDF                               | 413 `media.file_too_large`; 415                               | —                                        | Smaller, other                                                                                                                                                    |
| Over 20 uploads in ten minutes                                | 429                                                           | —                                        | —                                                                                                                                                                 |
| The operator refuses                                          | Attempt `FAILED`, event on the order, mail with the reason    | The reason                               | `offline-payment` again: 409 `payments.attempt_closed`, for ever. Card works; `/me/payments` works if on and signed in; a guest with only transfers: **dead end** |
| A deposit was confirmed, the balance is due                   | 409 `payments.already_paid`                                   | "Already paid" while money is owed       | Card, or the desk                                                                                                                                                 |
| 48 hours pass with the receipt waiting                        | Order cancelled, pieces on the shelf                          | `order.cancelled`                        | Seen as a product, 2                                                                                                                                              |
| Lost answer on the receipt                                    | It may be handed in                                           | —                                        | Again with only the reference: 200. With the same file: 422, the file is spent                                                                                    |

**What else changes.** Event `payment_receipt_submitted`; operators told once that a receipt waits; the file scanned as every upload is.

**Order and time.** `updatedAt` of the order moves the 48 hours, and only a change to the order's own row moves it [src/repositories/order/order-workflow.repository.ts:100]; starting the payment sets its reference on the order, handing in the receipt does not _(checked: an event is another row)_.

**Can it be taken back.** Not here. A signed-in buyer may withdraw the attempt in [paying for a record](../13-money/paying-for-a-record.md), after which this door answers `attempt_closed`.

## Seen as a product

1. **A late payment can buy a piece that is gone, and nobody is told.** checked. **Found:** `src/services/order/workflow/effects.ts:210` ignores the `false` of `markProductSold`: an order whose hold lapsed is paid with no piece. If another buyer holds the piece, it is sold from under their hold (`src/repositories/cart/reservation.repository.ts:242`, then `:268` consumes it). Cancelling such an order later puts the other buyer's sold piece back on sale (`:290`).
2. **The 48 hours should stop for money on its way.** checked. **Found:** `guard.payment_unsettled` (`src/services/order/workflow/effects.ts:135`) refuses only `PAID`: an order with a deposit (`PARTIALLY_PAID`) or with a handed-in receipt is cancelled by the sweep or by the buyer, with no refund of the deposit in `cancel_unpaid`.
3. **A refused transfer cannot be repeated, and two transfer methods share one attempt.** checked. **Found:** `src/services/checkout/offline-payment.service.ts:138` fixes the key `order-offline:<id>`; `src/services/order/order-payable-kind.ts:200` says the customer should be able to send another.
4. **A payment link is of no use with a redirect gateway.** checked. **Found:** `src/controllers/checkout/payment-link.controller.ts:74` leaves out `redirectUrl`.
5. **"Every refusal is the same refusal" has an exception.** checked. **Found:** a cancelled order's link passes `src/services/checkout/payment-link.service.ts:230` (which asks only `PAID`) and meets 409 in `startPaymentForOrder`; the audit row of that use is not written either.
6. **Resuming an attempt does not ask what is due now.** checked in code, not at a gateway. **Found:** `src/services/checkout/payment.service.ts:115`.
7. **A refund goes to the attempt that was started last, not to the one that was paid.** checked by reading. **Found:** `src/services/order/order-payable-kind.ts:152` mirrors provider and reference at each start and nothing writes them at confirmation (`:170`). Card form open in one tab, transfer started in another, card paid: a later refund asks the offline provider, which moves nothing and is recorded as succeeded (`src/services/payments/providers/offline.provider.ts:50`).
8. `GET /checkout/return/{providerKey}` leaves a person on JSON; `/payments/return` already does it right. Which of the two a gateway is given is configuration.
9. A buyer cannot choose between two online methods here.
10. `payableCents` of the offline door does not subtract a deposit while the attempt does: `src/services/checkout/offline-payment.service.ts:125`.
11. The order has no words for "receipt handed in, being checked".
12. The three reasons of `order_not_payable` deserve three sentences.

## Operations told here

| Operation                                                 | Journey | Scenario document                                                                                                                                     |
| --------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /checkout/{orderId}/pay`                            | J1      | [POST_checkout_orderId_pay.md](../../endpoints/scenarios/checkout/POST_checkout_orderId_pay.md)                                                       |
| `GET /checkout/return/{providerKey}`                      | J1      | [GET_checkout_return_providerKey.md](../../endpoints/scenarios/checkout/GET_checkout_return_providerKey.md)                                           |
| `POST /checkout/pay-link`                                 | J2      | [POST_checkout_pay_link.md](../../endpoints/scenarios/checkout/POST_checkout_pay_link.md)                                                             |
| `POST /checkout/{orderId}/offline-payment`                | J3      | [POST_checkout_orderId_offline_payment.md](../../endpoints/scenarios/checkout/POST_checkout_orderId_offline_payment.md)                               |
| `POST /checkout/{orderId}/offline-payment/receipt/upload` | J3      | [POST_checkout_orderId_offline_payment_receipt_upload.md](../../endpoints/scenarios/checkout/POST_checkout_orderId_offline_payment_receipt_upload.md) |
| `POST /checkout/{orderId}/offline-payment/receipt`        | J3      | [POST_checkout_orderId_offline_payment_receipt.md](../../endpoints/scenarios/checkout/POST_checkout_orderId_offline_payment_receipt.md)               |
