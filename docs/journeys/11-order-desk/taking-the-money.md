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
2. `POST /admin/orders/{id}/payment-links` `{ttlHours: 72, replaceExisting: true}` → 201 with the id, the **token**, the expiry and the amount. The token is in no later answer.
3. The page makes an address of it for the shop's own site, shows it once with a copy button, and the operator sends it. **The system sends nothing.**
4. The customer pays; the order turns to `paid` by the gateway's notice.

**Result.** A link bound to one amount.

**If, and else.**

| What is different                             | Answer                                                                 | What the person sees                                 | What next                                |
| --------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| The page was closed before copying            | —                                                                      | The token is gone                                    | A new one with `replaceExisting`         |
| `replaceExisting` false                       | 201, two live links                                                    | —                                                    | Revoke the old one                       |
| TTL 0 or over 8 760                           | 400                                                                    | —                                                    | —                                        |
| The order is edited afterwards                | The link reads `amount_changed`                                        | The payer is told only that it does not work         | Mint again                               |
| A deposit is recorded                         | Same                                                                   | —                                                    | Mint again: for the balance              |
| **Already paid, cancelled, or still a draft** | **201**, amount 0 for a paid one                                       | A link that cannot be paid; of a draft, one that can | Seen as a product 4                      |
| Second click                                  | 201 again, another link                                                | —                                                    | With `replaceExisting` the first is dead |
| Two operators both replacing                  | Both 201; a link minted between the two steps of the other may survive | —                                                    | Look at the list                         |
| Not in reach                                  | 404 `order.not_found`                                                  | —                                                    | —                                        |
| Session expired                               | 401                                                                    | —                                                    | —                                        |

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

1. `POST /admin/orders/{id}/payments` `{amountCents: 50000, method: "cash", effectiveAt?, bankRef?, receiptAssetId?, idempotencyKey}` → 201 `{transactionId, paidCents, status: "PARTIALLY_PAID"}`. The state stays `pending_payment`. The page must send its own key, made when the form opened.
2. Friday: the same with the other 50 000 and the bank's reference → `status: "PAID"`, and the order goes to `paid` by the same move that a gateway drives: pieces sold, invoice, code use confirmed, membership begun, downloads, confirmation mail to the customer and the note to staff.

**Result.** Two confirmed payments in the ledger, with the operator's id, and a paid order.

**If, and else.**

| What is different                                                  | Answer                                                      | What the person sees                             | What next                                          |
| ------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------- |
| Zero, negative                                                     | 400, or 422 `order_desk.payment_amount_invalid`             | —                                                | —                                                  |
| More than owed, or nothing is owed                                 | 422 `order_desk.payment_exceeds_owed` with `owed`           | The number                                       | A tip or overpayment cannot be recorded            |
| The sum settles and the operator may not make that move            | 403 `order.transition_capability_required`, nothing written | —                                                | Record less, or a colleague                        |
| Date unreadable                                                    | 422 `order_desk.effective_at_invalid`                       | —                                                | —                                                  |
| Date next year                                                     | 201                                                         | —                                                | Not bounded                                        |
| Second click with the same key                                     | 201, the first payment's answer; a second audit row         | One payment                                      | —                                                  |
| **No key, and two real instalments of the same amount and method** | 201, **the second is not recorded**                         | "Recorded"; `paidCents` did not move             | Always send a key                                  |
| A key already used on another order                                | 201 with **that** payment's id, nothing recorded here       | —                                                | Keys must be unique                                |
| **Cancelled order, whole amount**                                  | 201, money recorded, order stays cancelled                  | "Paid" in the answer, "cancelled" on the page    | **Dead end**, Seen as a product 2                  |
| Cancelled order or draft, a part                                   | 201, `PARTIALLY_PAID`                                       | —                                                | Same                                               |
| The move fails after the money was written                         | An error; the retry answers 201 and moves nothing           | A recorded payment, an unpaid order              | **Dead end**, Seen as a product 3                  |
| The customer pays by link at the same moment                       | Both arrive                                                 | The second one is flagged in the payments review | [13-money](../13-money/README.md)                  |
| A sale has one unit, already sold to another                       | 201, paid                                                   | Nothing                                          | See [finalising](draft-delivery-and-finalising.md) |

**What else changes.** Audit `OrderPaymentRecorded` every time, also for a repeat; the order's event names the operator; unpaid reminders are cancelled; revenue reports count from now, not from `effectiveAt` (`paidAt` is the moment of the move).

**Order and time.** The unique key decides between two identical requests. Two **different** part payments at once may both pass the "owed" check and together exceed it (checked in the code, not tried).

**Can it be taken back.** No. There is no reversal, and [refunds](refunds.md) refuses money that no gateway took.

## Seen as a product

1. **Found (checked):** without a client key the key is order + amount + method (src/services/order/order-payment-record.service.ts:114), so an equal second instalment is swallowed with a 201; and the look-up by key does not ask which order it was for (line 115).
2. **Found (checked):** there is no question about the state: a cancelled order takes money, and `driveOrderToPaid` answers `no_paid_state`, which this caller drops (src/services/order/order-payment-record.service.ts:209). A part payment also marks a cancelled order or a draft `PARTIALLY_PAID` (line 218).
3. **Found (checked):** the payment row is committed before the move, and the retry returns early on the key (src/services/order/order-payment-record.service.ts:176, 116), so a failed move strands the order; the payment review does not list it, since it is confirmed.
4. **Found (checked):** a link is minted in any state (src/services/checkout/payment-link.service.ts:97). For a draft it is **payable**, since a draft's category is pending (src/services/order/order-payable-kind.ts:112), and the paid draft has no move to paid: the money ends in the review queue as not applied.
5. **Found (checked):** `effectiveAt` is not bounded here (src/services/order/order-payment-record.service.ts:159), while a draft's is bounded to the last 30 days.
6. **Found (checked):** `checkout.order_not_payable` can never be answered: with nothing owed every amount is "more than owed" first (src/services/order/order-payment-record.service.ts:135-141).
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
