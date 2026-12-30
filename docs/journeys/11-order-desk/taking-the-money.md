# Taking the money

Two ways to be paid for an order that staff made: send the customer a link and let the gateway do it, or write down that cash or a transfer arrived. The first is checked by a machine. The second is one person's word, which is why it has its own power.

## Who, and what must be true first

- **List links**: `orders.view`. **Mint, revoke**: `order_desk.process`. **Record**: `order_desk.payments.create`, the capability `order_payments:manage`, in no ordinary role, plus `orders:manage` in effect when the sum settles the order (the move asks).
- What is owed is total − store credit applied − what has arrived. All in the order's currency.
- What the payer sees at the other end of a link is told in [12-buying](../12-buying/README.md); receipts handed in by the customer are in [13-money](../13-money/README.md).

## The map

```mermaid
flowchart TD
  O["Order waiting for payment"] --> L["Mint a link"]
  L --> T["The token, shown once"]
  T -->|"operator copies it"| P["Customer pays at the gateway"]
  L -->|"amount edited"| AC["amount_changed: dead link"]
  L -->|"time over"| EX["expired"]
  L -->|"revoke"| RV["revoked"]
  O --> R["Record a payment"]
  R -->|"a part"| PP["PARTIALLY_PAID, state unchanged"]
  PP --> R
  R -->|"the rest"| S["settle_payment"]
  P --> S
  S --> PAID["paid: pieces sold, invoice, mails"]
```

## Journeys

### J1. The operator sends a link

**Where they are.** The order in `pending_payment`, "Payment link".

1. `GET /admin/orders/{id}/payment-links` → earlier links, newest first, each with its status and how often it was opened.
2. `POST /admin/orders/{id}/payment-links` `{ttlHours: 72, replaceExisting: true}` → 201 with the id, the **token**, the whole address in `url` (#348), the expiry and the amount. Neither the token nor the address is in a later answer.
3. The page shows `url` once with a copy button, and the operator sends it. It is the setting `payment_link_path` (a path with `{token}`, per organisation) under `storefront_url`; until the shop sets it, `url` is null and the page can offer only the token. **The system sends nothing.**
4. The customer pays; the order turns to `paid` by the gateway's notice. One that was paid before and owes after an edit stays in its state and reads `PAID` again (#79).

**Result.** A link bound to one amount.

**If, and else.**

| What is different                               | Answer                                                                                                                  | What the person sees                         | What next                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------- |
| The page was closed before copying              | —                                                                                                                       | The token is gone                            | A new one with `replaceExisting`                    |
| `replaceExisting` false                         | 201, two live links                                                                                                     | —                                            | Revoke the old one                                  |
| TTL 0 or over 8 760                             | 400                                                                                                                     | —                                            | —                                                   |
| The order is edited afterwards                  | The link reads `amount_changed`                                                                                         | The payer is told only that it does not work | Mint again                                          |
| A deposit is recorded                           | Same                                                                                                                    | —                                            | Mint again: for the balance                         |
| Still a draft                                   | 409 `order_payment.order_draft`, nothing revoked                                                                        | —                                            | Finalise first                                      |
| Already paid, or nothing left to pay            | 409 `checkout.order_not_payable`, nothing revoked (#348)                                                                | —                                            | —                                                   |
| It was paid, and an edit raised its total (#79) | 201; the amount is the balance alone. In any state that has not ended; a closed one is 409 `checkout.order_not_payable` | The payer is asked for the difference        | The order reads `PAID` again, in the state it is in |
| Ended (cancelled, refunded, delivered)          | 409 `order_payment.order_ended`, nothing revoked (#348)                                                                 | —                                            | —                                                   |
| Second click                                    | 201 again, another link                                                                                                 | —                                            | With `replaceExisting` the first is dead            |
| Two operators both replacing                    | Both 201; a link minted between the two steps of the other may survive                                                  | —                                            | Look at the list                                    |
| Not in reach                                    | 404 `order.not_found`                                                                                                   | —                                            | —                                                   |
| Session expired                                 | 401                                                                                                                     | —                                            | —                                                   |

**What else changes.** Audit `PaymentLinkMinted`; revokes by replacement are not audited one by one (_unverified_). The order itself: nothing.

**Order and time.** The link lives past the order's own 48 hours: a customer may open a live link for an order the sweep cancelled, and is refused. **Can it be taken back.** J2.

### J2. The link went to the wrong person

1. `DELETE /admin/orders/{id}/payment-links/{linkId}` → 200 with the list as it now is.

**Where they are.** The list of links. **Result.** Dead at once. A payment that was already started at the gateway goes on.

**If, and else.**

| What is different             | Answer                       | What the person sees | What next |
| ----------------------------- | ---------------------------- | -------------------- | --------- |
| Already revoked, second click | 404 `payment_link.not_found` | Treat as done        | —         |
| A link of another order       | 404 `payment_link.not_found` | —                    | —         |
| Expired                       | 200, marked revoked          | —                    | —         |

**What else changes.** Audit `PaymentLinkRevoked`. **Order and time.** Opening and revoking in the same second: whoever is first. **Can it be taken back.** Mint another.

### J3. Half in cash today, the rest by transfer on Friday

**Where they are.** The order, 1 000 owed, "Record a payment".

1. `POST /admin/orders/{id}/payments` `{amountCents: 50000, method: "cash", effectiveAt?, bankRef?, receiptAssetId?, idempotencyKey?}` → 201 `{transactionId, paidCents, status: "PARTIALLY_PAID"}`. The state stays `pending_payment`. A request without a key is a payment of its own; the page should send its own key, made when the form opened, so a double click records one.
2. Friday: the same with the other 50 000 and the bank's reference → `status: "PAID"`, and the order goes to `paid` by the same move that a gateway drives: pieces sold, invoice, code use confirmed, membership begun, downloads, confirmation mail to the customer and the note to staff.

**Result.** Two confirmed payments in the ledger, with the operator's id, and a paid order.

**If, and else.**

| What is different                                              | Answer                                                                                                     | What the person sees                                | What next                                                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Zero, negative                                                 | 400, or 422 `order_desk.payment_amount_invalid`                                                            | —                                                   | —                                                                                             |
| It was paid, and an edit raised its total (#79)                | 201; the balance makes it `PAID` again, in the state it is in. The customer may pay it online instead (J1) | Paid                                                | —                                                                                             |
| Nothing is owed                                                | 409 `checkout.order_not_payable`                                                                           | —                                                   | —                                                                                             |
| An amount no column holds (over 2,147,483,647 minor units)     | 400, on `amountCents`                                                                                      | The field's own limit                               | —                                                                                             |
| More than owed                                                 | 422 `order_desk.payment_exceeds_owed` with `owed`                                                          | The number                                          | A tip or overpayment cannot be recorded                                                       |
| The sum settles and the operator may not make that move        | 403 `order.transition_capability_required`, nothing written                                                | —                                                   | Record less, or a colleague                                                                   |
| Date unreadable                                                | 422 `order_desk.effective_at_invalid`                                                                      | —                                                   | —                                                                                             |
| A future date, or older than the desk's backdating window      | 422 `order_payment.effective_at_future` / `order_payment.effective_at_too_old` with `maxDays`              | The bound in days                                   | The setting `order_backdate_max_days`                                                         |
| Second click with the same key                                 | 201, the first payment's answer; a second audit row                                                        | One payment                                         | —                                                                                             |
| No key, and two real instalments of the same amount and method | 201 and 201, two payments                                                                                  | Both recorded                                       | —                                                                                             |
| A key already used on another order                            | 409 `order_payment.key_reused`, nothing recorded                                                           | —                                                   | Keys must be unique                                                                           |
| A draft                                                        | 409 `order_payment.order_draft`, nothing written                                                           | —                                                   | Finalise first                                                                                |
| Delivered, cancelled or refunded                               | 409 `order_payment.order_ended` with the state in `details.status`, nothing written                        | —                                                   | —                                                                                             |
| Closed                                                         | 409 `order_payment.order_closed`, nothing written                                                          | —                                                   | Only a finished order is closed; reopened, it is still 409 `order_payment.order_ended`        |
| The move fails after the money was written, a key was sent     | An error; a retry with the same key drives the move the first request left undone                          | A recorded payment, an unpaid order until the retry | Retry with the same key                                                                       |
| The same, no key was sent                                      | An error; the same amount and method sent again is 201 and finishes the order, with no second payment      | A recorded payment, then a paid order               | Press again with what was typed. Another amount or method is 409 `checkout.order_not_payable` |
| The customer pays by link at the same moment                   | Both arrive                                                                                                | The second one is flagged in the payments review    | [13-money](../13-money/README.md)                                                             |
| A sale has one unit, already sold to another                   | 201, paid, and an order event `stock_unavailable_at_sale`                                                  | The order's history names the piece                 | Refund or find the piece; see [finalising](draft-delivery-and-finalising.md)                  |

**What else changes.** Audit `OrderPaymentRecorded` every time, also for a repeat; the order's event names the operator; unpaid reminders are cancelled; revenue reports count from now, not from `effectiveAt` (`paidAt` is the moment of the move).

**Order and time.** The unique key decides between two identical requests. Two **different** part payments at once may both pass the "owed" check and together exceed it (checked in the code, not tried).

**Can it be taken back.** Give it back and record that: [refunds J3](refunds.md).

## Seen as a product

1. **Fixed (F-107):** Without a client key each request gets its own random key, and a replayed key spent on another order answers 409 `order_payment.key_reused` (src/services/order/order-payment-record.service.ts:132-140). Two requests at the same moment, each with no key, are decided one after the other under the order's lock: together they never record more than is owed, and the second is told so (409 `checkout.order_not_payable`, or 422 `order_desk.payment_exceeds_owed` with what is left).
2. **Fixed (F-108):** `recordOrderPayment` refuses a closed order, a draft and an order in a terminal state before writing any money (src/services/order/order-payment-record.service.ts:169-185).
3. **Fixed (F-109, #255):** a settling payment asks the permission before the ledger row is written, and a request that comes again finishes an order whose move failed: by its key, or, with no key, when nothing is owed any more and it names the amount and the method of a payment recorded on the order (`finishRecordedPayment`, src/services/order/order-payment-record.service.ts). No second payment row is written.
4. **Fixed (F-110):** minting a link on a draft is 409 `order_payment.order_draft`, before any live link is revoked, and a link whose order went back to a draft is refused at use as not payable (`mintPaymentLink`, `resolvePaymentLink`, src/services/checkout/payment-link.service.ts:106-111, 239-241). **Fixed (#348):** a paid or ended order gets no link (409); a link whose order ended after it was made is refused at use with `reason: order_ended` in the audit (F-519).
5. **Fixed (F-111):** `parsePaymentDate` bounds `effectiveAt` to the desk's backdating window and refuses a future date (`assertPaymentDateInWindow`, src/services/order/order-payment-record.service.ts:310-350).
6. **Fixed (F-639):** nothing owed is asked before "more than owed": an order with nothing owed is 409 `checkout.order_not_payable`, and 422 `order_desk.payment_exceeds_owed` is for an amount over a positive balance (src/services/order/order-payment-record.service.ts:197-206).
7. `method` is free text: "cash", "Cash" and "نقد" are three methods in a report. Offer the list of [payment methods](../13-money/payment-methods.md).
8. `receiptAssetId` is stored as sent and not looked up.
9. A link that nobody mails is half a feature. Decide: "send it to the customer's address" as a tick.
10. The answer of minting carries a token and no address; every client must know the shop's path.

## Operations told here

| Operation                                          | Journey | Scenario document                                                                                 |
| -------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `GET /admin/orders/{id}/payment-links`             | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_orders_id_payment-links.md)           |
| `POST /admin/orders/{id}/payment-links`            | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_payment-links.md)          |
| `DELETE /admin/orders/{id}/payment-links/{linkId}` | J2      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_orders_id_payment-links_linkId.md) |
| `POST /admin/orders/{id}/payments`                 | J3      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_payments.md)               |
