# Paying an order

An order that waits for money is paid by card in the page, at a gateway's own page, by the bearer of a payment link, or by a transfer that a person checks. One settlement stands behind all four ([money](../13-money/README.md)); this file tells the order's own doors.

## Who, and what must be true first

- **The order's owner**, or **the guest** whose `cart_token` cookie made it, or anybody signed in whose confirmed email, or confirmed phone, is the one a guest order was placed with [src/services/checkout/order-access.ts]. Everybody else gets 404 `order.not_found`.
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
  Refused --> Transfer: "offline payment started again, a new attempt"
  Waiting --> Cancelled: "buyer, operator or 48 hours"
  Claimed --> Claimed: "48 hours: not cancelled while the receipt waits"
  Paid --> [*]
  Cancelled --> [*]
```

## Journeys

### J1. A buyer pays by card, in the page or at the gateway

**Where they are.** Just after [the checkout](checkout.md), or "Pay now" on an unpaid order.

1. `POST /checkout/{orderId}/pay`, with no body, or `{storeCard: true}` to keep the card for a membership's renewal, and `returnUrl` for the page a redirect gateway sends them back to. That page must be on the shop's storefront address or one listed in `storefront_return_origins`; another is 422 `payments.return_url_not_allowed`, and no attempt is started. A resumed attempt (a card form handed the same secret again) does not read `returnUrl` at all, neither checks nor stores it: it keeps the page it was started with. A redirect gateway never resumes, so there a `returnUrl` is always checked.
2. The server starts an attempt with the default provider: 200 with `clientSecret` and `publishableKey` (card form in the page), or both empty and a `redirectUrl` (leave for it).
3. Card form: they confirm; the bank may ask its question; the page waits. The gateway's notice settles the order.
4. Redirect: they pay there; the gateway sends the browser back. To `GET /checkout/return/{providerKey}` if that is the address the provider was given → 200 `{"status": "confirmed"}`; or to the payments' own return, which sends the browser on to a page ([paying for a record](../13-money/paying-for-a-record.md)).
5. The page reads the order ([own orders](own-orders.md)) until it is paid. That read is the truth.

**Result.** `paid`: in one transaction the wallet hold is taken, the payment marked, the pieces sold, the waitlist told that this buyer bought, code uses confirmed, the invoice issued, a membership begun. After it: `order.confirmation` to the buyer, `order.paid.ops` to operators, download rights, the kept card [src/services/order/workflow/default-workflow.ts:183].

**If, and else.**

| What is different                                                                                                           | Answer                                                                                                                        | What the person sees                          | What next                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Paid already, cancelled, or nothing due                                                                                     | 409 `checkout.order_not_payable`                                                                                              | Three different truths in one sentence        | Read the order                                                                                                |
| It was paid, and the shop's edit left it owing (#79)                                                                        | 200; the attempt is for the balance alone. In any state that has not ended; a closed order is 409                             | Asked for the difference                      | Paid: `PAID` in the state it is in, no second confirmation mail. Given up or declined: the order is as it was |
| Not theirs; the guest's cookie is gone (cleared, or cleared by signing in, which merges the cart)                           | 404 `order.not_found`                                                                                                         | "No such order"                               | Sign in with the same email or phone; else a payment link from the shop; else **dead end**                    |
| Provider does not take the currency                                                                                         | 409 `payment_gateway.currency_not_supported`                                                                                  | Cannot pay                                    | A transfer, if offered; else **dead end**                                                                     |
| The default provider is not set up                                                                                          | 503 `payment.provider_unknown` (_unverified_ which of the two providers' keys)                                                | Cannot pay                                    | As above                                                                                                      |
| Second press, reload, other device (card)                                                                                   | 200, the same attempt's secret                                                                                                | The form again                                | `storeCard` of the second press is ignored                                                                    |
| The same at a redirect gateway                                                                                              | 200, a new attempt, a new page                                                                                                | Two pages may be open                         | If both are paid, the second is kept, flagged, and an operator told                                           |
| Card declined                                                                                                               | The attempt stays; event `payment_failed`                                                                                     | The form says so                              | Another card                                                                                                  |
| Cancelled at the gateway                                                                                                    | Event `payment_abandoned`; the order is free for a new attempt                                                                | `cancelled`                                   | Pay again                                                                                                     |
| They close the tab                                                                                                          | Nothing                                                                                                                       | Unpaid order                                  | "Pay now" later                                                                                               |
| The desk took a deposit after the attempt began                                                                             | 200; the old attempt is closed `CANCELLED` and a new one starts for the balance (F-106)                                       | Asked for what is owed now                    | —                                                                                                             |
| The order was cancelled between the press and the money                                                                     | Attempt confirmed, flagged, operators told                                                                                    | "Failed" or a cancelled order, and money gone | Support refunds                                                                                               |
| The same while a balance was open (#79)                                                                                     | The open payment is withdrawn at the gateway where it can be; what arrives all the same is confirmed, flagged, operators told | The form stops working                        | Support refunds what slipped through                                                                          |
| The piece was taken by another buyer's hold while they paid                                                                 | Paid; the piece stays with its holder; order event `stock_unavailable_at_sale` (F-090)                                        | "Thank you"                                   | An operator reads the event and refunds or finds the piece                                                    |
| Return address opened twice, or with nonsense                                                                               | 200, same status; unknown reference reads `cancelled`                                                                         | —                                             | —                                                                                                             |
| A reference another provider started, on this provider's return                                                             | Settles nothing; answers as an unknown reference does, `cancelled`                                                            | —                                             | —                                                                                                             |
| Return for an unknown provider                                                                                              | 404 `payment.provider_unknown`                                                                                                | Bare JSON                                     | **Dead end**                                                                                                  |
| Any return here                                                                                                             | 200 JSON                                                                                                                      | A line of JSON in the browser                 | **Dead end** unless the storefront stands in front of this address                                            |
| The session ended while at the bank                                                                                         | The return needs none                                                                                                         | —                                             | Sign in to read the order                                                                                     |
| More than 20 presses a minute, or the address has tripped `commerce.payment_attempt` (failed returns are counted toward it) | 429                                                                                                                           | Wait                                          | —                                                                                                             |
| Settlement could not write an invoice                                                                                       | Paid; order event `invoice_not_issued`, operations told                                                                       | No invoice: see [invoices](invoices.md)       | —                                                                                                             |

**What else changes.** Payment attempts and their notices: 13-money. Events on the order. Mail in the order's language; none when the order is marked silent. A module's own kinds of line are delivered after the commit, and a failure there is logged, not undone.

**Order and time.** Notice and return race; whichever is second finds it done. An order is settled once; a second confirmation is money that bought nothing and is flagged.

**Can it be taken back.** Before dispatch: cancel ([own orders](own-orders.md)), which refunds.

### J2. Somebody pays from a link the shop sent

**Where they are.** A message with an address the storefront owns, the token in it. The operator made it (11-order-desk); it lives 72 hours and is bound to the sum that was due then.

1. The page sends `POST /checkout/pay-link` with `token` → 200 with `orderNumber`, `amountCents`, `currency`, `clientSecret`, `publishableKey`, and `redirectUrl` when the gateway finishes on its own page. No session, no cookie, no names.
2. They pay in the card form, or the page sends them to `redirectUrl`.

**If, and else.**

| What is different                                                                                                        | Answer                                           | What the person sees       | What next                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------- |
| Wrong, expired, revoked, sum moved, order paid, order ended (cancelled, refunded, delivered) or closed after it was paid | 404 `payment_link.unusable`, one answer          | "This link does not work"  | Ask the shop. The reason is only in the audit log (`order_ended` for an ended order, F-519) |
| The order went back to a draft                                                                                           | 404 `payment_link.unusable`                      | "This link does not work"  | Ask the shop                                                                                |
| The default provider is a redirect one                                                                                   | 200 with empty secrets and `redirectUrl` (F-206) | The gateway's page         | Pay there                                                                                   |
| Opened twice                                                                                                             | 200 again; counted                               | Same                       | Links are not single use                                                                    |
| Forwarded to somebody                                                                                                    | 200                                              | They may pay; nothing else | —                                                                                           |
| Over 30 in ten minutes                                                                                                   | 429                                              | Wait                       | —                                                                                           |

**What else changes.** An audit row `PaymentLinkUsed` for each use, good or refused. **Can it be taken back.** The operator revokes the link.

### J3. A buyer pays by bank transfer

**Where they are.** They chose an offline way from [the list](checkout.md).

1. `POST /checkout/{orderId}/offline-payment` with `paymentMethodKey` → 201 with `transactionId`, `trackingCode`, `amountMinor`, `currencyCode`, `instructions` (the method's text, in the one language it was written in).
2. They transfer, days later, with the tracking code as the reference.
3. They choose a photo or a PDF: `POST /checkout/{orderId}/offline-payment/receipt/upload` (multipart, field `file`, up to 10 MB) → an asset id. It is private and good for this order, this sender and one use.
4. `POST /checkout/{orderId}/offline-payment/receipt` with `reference` (up to 200) or `receiptAssetId` or both → 200 `CLAIMED`.
5. An operator decides in [payment review](../13-money/payment-review.md). Confirmed: the order is paid as in J1.

**Result.** The attempt waits for a person. The order is still waiting for payment and its 48 hours run, but once a receipt is handed in the sweep does not cancel it (F-104).

**If, and else.**

| What is different                                             | Answer                                                                      | What the person sees     | What next                                                                                                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Method gone or off                                            | 404 `payment.method_not_found`                                              | —                        | Reload the ways                                                                                                                                             |
| An online method's key                                        | 422 `payment.method_not_offline`                                            | —                        | J1                                                                                                                                                          |
| Its provider is missing                                       | 422 `payment.provider_unknown`                                              | —                        | Another way                                                                                                                                                 |
| Method does not list the currency                             | 422 `payments.currency_not_supported`                                       | —                        | Another way                                                                                                                                                 |
| Pressed again                                                 | 201, the same attempt                                                       | Same code                | —                                                                                                                                                           |
| Another offline method chosen second                          | 201, an attempt of its own with its own instructions (F-105)                | Another tracking code    | Pay by the one chosen last: a receipt goes to the latest attempt                                                                                            |
| Neither reference nor file                                    | 422 `payment.receipt_required`                                              | Error                    | One of them                                                                                                                                                 |
| Receipt before the start, or a card attempt is the latest one | 404 `payment.transaction_not_found`                                         | "No such payment"        | Start J3; if it was started before the card attempt, the start answers but the receipt still looks at the latest: **dead end** _(the latest is the card's)_ |
| Already decided                                               | 409 `payment.not_claimable`                                                 | —                        | Read the order                                                                                                                                              |
| Not this order's file, another person's, used                 | 422, one message                                                            | "Receipt not found"      | Upload again                                                                                                                                                |
| Uploaded as a guest, then signed in                           | 422, as above                                                               | —                        | Upload again                                                                                                                                                |
| No file                                                       | 400 `media.file_required`                                                   | —                        | —                                                                                                                                                           |
| Over 10 MB; not an image or PDF                               | 413 `media.file_too_large`; 415                                             | —                        | Smaller, other                                                                                                                                              |
| Over 20 uploads in ten minutes                                | 429                                                                         | —                        | —                                                                                                                                                           |
| The operator refuses                                          | Attempt `FAILED`, event on the order, mail with the reason                  | The reason               | `offline-payment` again: 201, a new attempt with a new tracking code (F-105); or the card                                                                   |
| A transfer was confirmed, and an edit left a balance (#79)    | 201, a new attempt for the balance, with its own tracking code              | Asked for the difference | —                                                                                                                                                           |
| 48 hours pass with the receipt waiting                        | Not cancelled: the sweep is refused (`order.cancel_receipt_waiting`, F-104) | Still waiting            | The operator decides the receipt                                                                                                                            |
| Lost answer on the receipt                                    | It may be handed in                                                         | —                        | Again with only the reference: 200. With the same file: 422, the file is spent                                                                              |

**What else changes.** Event `payment_receipt_submitted`; operators told once that a receipt waits; the file scanned as every upload is.

**Order and time.** `updatedAt` of the order moves the 48 hours, and only a change to the order's own row moves it [src/repositories/order/order-workflow.repository.ts:100]; starting the payment sets its reference on the order, handing in the receipt does not _(checked: an event is another row)_.

**Can it be taken back.** Not here. A signed-in buyer may withdraw the attempt in [paying for a record](../13-money/paying-for-a-record.md); this door then starts a new attempt (_unverified_ for a withdrawn attempt: the key counts closed attempts of the method).

## Seen as a product

1. **Fixed (F-090):** `effect.mark_pieces_sold` sells only the order's own pieces (`sellPieceToOrder`), leaves another buyer's hold alone and writes a `stock_unavailable_at_sale` event on the order for what it could not take (`src/services/order/workflow/effects.ts`).
2. **Fixed (F-104):** `guard.payment_unsettled` also refuses `PARTIALLY_PAID` orders and orders with a claimed receipt waiting, so neither the sweep nor the buyer cancels them without a refund (`src/services/order/workflow/effects.ts`).
3. **Fixed (F-105):** the offline attempt's key includes the method and the number of closed attempts (`order-offline:<id>:<method>:<n>` in `src/services/checkout/offline-payment.service.ts`), so a refused transfer can be repeated and two methods do not share one attempt.
4. **Fixed (F-206):** `src/controllers/checkout/payment-link.controller.ts` returns `redirectUrl` when the gateway gives one.
5. **Fixed (F-519):** a link on an order in a terminal state is refused at the link check with the same 404, and the audit row `payment_link.used` records `reason: order_ended` (`src/services/checkout/payment-link.service.ts`).
6. **Fixed (F-106):** `startPaymentForOrder` compares an open attempt's amount with what is owed now and, when it differs, cancels it and starts a new one for the balance (`src/services/checkout/payment.service.ts`).
7. **Fixed (F-102):** `afterConfirmed` in `src/services/order/order-payable-kind.ts` writes the paid attempt's provider and reference to the order, so a refund goes to the gateway that was charged.
8. `GET /checkout/return/{providerKey}` leaves a person on JSON; `/payments/return` already does it right. Which of the two a gateway is given is configuration.
9. A buyer cannot choose between two online methods here.
10. **Fixed (#79):** the offline door subtracts what was received, as the attempt does (`src/services/checkout/offline-payment.service.ts`).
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
