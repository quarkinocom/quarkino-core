# Refunds

Giving the customer's money back through the gateway that took it, and settling the rare attempt whose end nobody knows: the request left, and no answer came. Writing money twice to a customer and writing it never are both worse than asking a person, so such an attempt waits in a queue.

## Who, and what must be true first

- **Refund**: `orders.process`, and the move's own capability. **Read the queue**: `orders.list`. **Decide**: `orders.refund_resolve.create`.
- The order is `paid`. What a gateway took goes back through it; what a person took goes back by hand (J3). The whole rest is given back; a part is not possible here.
- The queue has no feature switch, so it works while `checkout` is off; the refund button does not.
- A customer's own cancel or withdrawal before dispatch, and returns after delivery, are in [12-buying](../12-buying/README.md).

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING : claim written, money reserved
  PENDING --> SUCCEEDED : gateway said yes
  PENDING --> FAILED : gateway said no, claim given back
  PENDING --> ERROR : no answer, claim kept
  PENDING --> PENDING : the process died
  ERROR --> SUCCEEDED : operator found the money left
  ERROR --> FAILED : operator found it did not
  PENDING --> FAILED : operator, when stale
  PENDING --> SUCCEEDED : operator, when stale
```

## Journeys

### J1. An operator refunds an order

**Where they are.** A paid order, "Refund". `refundSupported` in the order's read tells whether the gateway can.

1. "Refund 1 250" → `POST /admin/orders/{id}/refund`, no body, and an optional `Idempotency-Key`: a repeat with the same key answers the first answer (`Idempotent-Replayed: true`) and writes nothing.
2. Under the order's lock what the gateway still holds (its charge, less what has gone back) is worked out and **reserved**, and an attempt row is written. Then the gateway is asked, with a key made of the order, what was refunded before, and the amount.
3. Yes → the move runs: payment `REFUNDED`, slot seat free, the store-credit part back in the wallet (unless the setting `wallet_refundable` is off), downloads revoked, membership cancelled → 200 with the order in `refunded`.

**Result.** Money on its way, order finished. **The pieces are not put back on the shelf, the code's use is not returned, and the customer is not mailed**, all by the seeded move.

**If, and else.**

| What is different                                                    | Answer                                                                                                                                                                                                                                               | What the person sees                                                                                 | What next                                          |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Any state but `paid` (shipped, delivered, cancelled)                 | 409 `order.invalid_status_transition`                                                                                                                                                                                                                | —                                                                                                    | Claims and returns, 12-buying                      |
| Already refunded, second click                                       | 409 `order.invalid_status_transition`                                                                                                                                                                                                                | Done                                                                                                 | —                                                  |
| Paid, all or in part, by hand or at a gateway with no refund (#79)   | 422 `order.refund_return_by_hand_first` with `amount`                                                                                                                                                                                                | How much to give back by hand                                                                        | J3; the last of it moves the order by itself       |
| An edit had brought the total below what the card paid (#79)         | 200; the whole charge goes back, not only the new total; so does a cancel. The reports and the customer's figures take off the order's total alone                                                                                                   | All of the money is on its way                                                                       | —                                                  |
| It was paid twice: once, then its balance after an edit (#79)        | 200; one refund for each payment, the newest first, each at its own gateway and for no more than it took; so does a cancel, and a return that takes more than the newest holds                                                                       | `refunds` lists them one by one                                                                      | —                                                  |
| The second of those is refused after the first went through          | 502 `order_payment.refund_refused_in_part`, saying how much went back; the first stays `SUCCEEDED` and counted, event `partially_refunded` with the amount, the order stays in its state. Payments not reached yet are attempts `FAILED`, "Not sent" | What went back, and what did not                                                                     | Press again: only the rest is sent                 |
| The balance is paid at the moment the order is cancelled or refunded | 409 `common.changed_since_read`; what was refunded before it is counted                                                                                                                                                                              | "The order changed"                                                                                  | Press again: the new payment goes back too         |
| Payment marked as refunded while the state is `paid`                 | 422 `order.already_refunded`                                                                                                                                                                                                                         | —                                                                                                    | The owner, or the workflow                         |
| The gateway says no                                                  | 502 `order_payment.refund_refused`; attempt `FAILED`, reservation returned, order `paid`                                                                                                                                                             | The gateway's reason is in the attempt                                                               | Try again: a second row, the same key              |
| The gateway is not configured any more                               | As at a gateway with no refund: 422 `order.refund_return_by_hand_first`                                                                                                                                                                              | —                                                                                                    | Configure it                                       |
| **No answer came**                                                   | 502 `order_payment.refund_unanswered`; attempt `ERROR`, reservation kept, order `paid`                                                                                                                                                               | "Unknown. Do not press again"                                                                        | J2                                                 |
| Pressed again after that                                             | 409 `refund_resolution.attempt_unanswered`; the order stays `paid`                                                                                                                                                                                   | "Decide the open refund first"                                                                       | J2, then press again                               |
| The process dies between reservation and answer                      | Nothing; attempt `PENDING`. Pressed again: 409 `refund_resolution.attempt_in_flight` for 15 minutes, then 409 `refund_resolution.attempt_unanswered`; the order stays `paid`                                                                         | "Wait", then "Decide the open refund first"                                                          | J2                                                 |
| Operator without the move's capability                               | 403                                                                                                                                                                                                                                                  | —                                                                                                    | —                                                  |
| Two operators at once                                                | One sends; the other is 409 `refund_resolution.attempt_in_flight` while the first waits at the gateway                                                                                                                                               | "A refund is already at the payment provider"                                                        | One refund                                         |
| Gateway yes, then our write fails                                    | 500; attempt `SUCCEEDED`, order `paid`                                                                                                                                                                                                               | —                                                                                                    | Press again: nothing left to send, the order moves |
| A refund made at the gateway's own site                              | Comes as a notice; its amount is a refund attempt of its own                                                                                                                                                                                         | The refunded total follows it, part or whole; the order moves by itself once the card's part is back | [Notices](../13-money/notices-from-outside.md)     |

**What else changes.** Audit `OrderRefund`; attempt row; order event; `commerce.order.stateChanged`; wallet entry and its mail; reports.

**Order and time.** The lock makes refunds of one order queue up. Days pass until the customer's bank shows it; nothing here says so. **Can it be taken back.** No.

### J2. Somebody settles an attempt nobody knows the end of

**Where they are.** "Refunds to decide". Empty on a good day.

1. `GET /admin/refund-attempts/` → every `ERROR`, and each `PENDING` older than 15 minutes, which no call can still answer; oldest first, paged. `stalePendingMinutes` asks for another age. `q` searches the gateway's reference.
2. The operator looks in the gateway's own site for the payment named in the row.
3. `POST /admin/refund-attempts/{id}/resolve` `{outcome: "SUCCEEDED" | "FAILED", note, refundRef?}` → 200 with the row, who and when.
4. `SUCCEEDED`: the reservation stays. The order is still `paid`: they press "Refund" on it, nothing is sent, and it moves to `refunded`. `FAILED`: the reservation is returned, and "Refund" sends for real, with the same key, so that a gateway that did get the first one answers the same.

**Result.** The attempt is terminal, with a person's name and note.

**If, and else.**

| What is different                                                          | Answer                                                                                                                                                                     | What the person sees                    | What next                                                                                                                            |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Note empty / spaces                                                        | 400 / 422 `refund_resolution.note_required`                                                                                                                                | —                                       | Where did you look, what did you find                                                                                                |
| A colleague decided first, second click                                    | 409 `refund_resolution.already_terminal` with its outcome                                                                                                                  | "Decided as failed"                     | Read                                                                                                                                 |
| Unknown, other organisation                                                | 404 `refund_resolution.not_found`                                                                                                                                          | —                                       | —                                                                                                                                    |
| A `PENDING` younger than 15 minutes                                        | 409 `refund_resolution.attempt_in_flight`                                                                                                                                  | "Wait for its answer"                   | The call may still be running                                                                                                        |
| Decided `FAILED` and it had succeeded                                      | 200; a retry asks with the same key                                                                                                                                        | Depends on the gateway's memory         | Danger: an old key may be forgotten                                                                                                  |
| The gateway announced a refund on this order meanwhile (`charge.refunded`) | 200 as usual: the notice did not decide the attempt, which stays listed. It counted only what went past the order's refunded total, so the attempt's money is counted once | The order's refunds show the money once | Decide it as usual. Decided `FAILED` when the gateway did refund it, the order sits below the gateway's figure until its next notice |
| `stalePendingMinutes` 0 or over 20 160                                     | 400                                                                                                                                                                        | —                                       | —                                                                                                                                    |
| No power to decide                                                         | 403                                                                                                                                                                        | Read only                               | —                                                                                                                                    |

**What else changes.** The attempt, and the order's refunded amount on `FAILED`. Audit: `refund_attempt.resolve`, with the amount and the note. No mail.

**Order and time.** Under the order's lock and read again inside it. An answer that comes after a person decided writes nothing and gives nothing back a second time; it is an error in the log.

**Can it be taken back.** No: terminal.

### J3. Money received by hand is given back

**Where they are.** An order with recorded cash, a transfer whose receipt was confirmed, or a payment at a gateway that has no refund, which is every redirect gateway (#79). Its timeline may say `refund_due` with an amount: it was cancelled, or a return on it was accepted. The order's own read says it as numbers (#348): `moneyByHand.heldCents`, what only a person can give back and has not, and `moneyByHand.dueCents`, what of it is owed now, an overpayment left by an edit included (#79).

1. They hand the money over, or send the transfer from the bank.
2. `POST /admin/orders/{id}/payments/returns` `{amountCents, method, reason, effectiveAt?, bankRef?, receiptAssetId?, idempotencyKey}` → 201 `{transactionId, paidCents, status}`.

**Result.** An outgoing payment in the ledger, with the reason and the reference of the transfer (`bankRef`). What an edit left above the total goes back so too, and the order stays paid. A deposit given back leaves the order unpaid, so it can be cancelled. The last of a paid order's money makes it `refunded`; a cancelled or delivered order keeps its state and its payment says `REFUNDED`.

**If, and else.**

| What is different                                    | Answer                                                      | What the person sees | What next                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------- | -------------------- | ---------------------------------------------------------- |
| More than is held                                    | 422 `order_payment.return_exceeds_held` with `held`         | The number           | Less                                                       |
| No reason                                            | 400, or 422 `order_desk.reason_required` for spaces         | —                    | Say why                                                    |
| Part of the order was paid at a gateway that refunds | 201; the order stays `paid`                                 | —                    | [J1](#j1-an-operator-refunds-an-order) for the card's part |
| The order is closed                                  | 409 `order_payment.order_closed`                            | —                    | [Reopen it](closing-and-reopening.md)                      |
| Tomorrow's date, or too old                          | 422, as for a payment                                       | —                    | —                                                          |
| The last of it, by somebody who may not refund       | 403 `order.transition_capability_required`, nothing written | —                    | A colleague                                                |
| Second click with the same key                       | 201, the first one's answer                                 | One return           | —                                                          |

**What else changes.** Audit `OrderPaymentReturned`; the order's timeline; for a settled order a refund attempt, so the reports count it, less what was held past the total (#79).

**Can it be taken back.** Record a payment again, while the order still takes one.

### J5. A card paid more than the order costs now

**Where they are.** A paid order that an edit made cheaper. `settlement.gatewayRefundableCents` on the order's read (and on every edit's answer) is what of `refundableCents` a gateway holds.

1. "Give back 400" → `POST /admin/orders/{id}/payments/excess-refund`, no body, and an optional `Idempotency-Key` → 201 `{amountCents, status, settlement}`.

**Result.** The money goes back through the gateway that took it, the newest payment first. The order stays paid, in its state, with its stock. `refundedCents` counts it; the sale's figures in the reports do not (#79).

**If, and else.**

| What is different                          | Answer                                                          | What the person sees  | What next                                                               |
| ------------------------------------------ | --------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------- |
| Nothing above the total, or a second click | 409 `order_payment.no_excess_held`                              | —                     | Read the order again                                                    |
| Part of it a person must give back         | 201 for the gateway's part                                      | `handReturnableCents` | [J3](#j3-money-received-by-hand-is-given-back)                          |
| The gateway gives nothing back             | `gatewayRefundableCents` is 0, `handReturnableCents` the amount | "Record the return"   | [J3](#j3-money-received-by-hand-is-given-back)                          |
| The gateway refuses, or does not answer    | As in [J1](#j1-an-operator-refunds-an-order)                    | —                     | Again, or [J2](#j2-somebody-settles-an-attempt-nobody-knows-the-end-of) |

**What else changes.** Audit `order.excess_refunded` with the amount; the order's timeline (`excess_refunded`); a refund attempt. No mail.

**Can it be taken back.** No. Raise the total again and the order owes it.

### J6. A payment arrives for more than the order costs

**Where they are.** An unpaid order was made cheaper while its customer was at the gateway, or after they sent a transfer. The old amount is confirmed.

**Result.** The order is paid and invoiced for what it costs now. It says what it received (`paidCents`), its timeline says `paid_above_total` with the two amounts, and `settlement.refundableCents` is the difference. The card's part goes back with [J5](#j5-a-card-paid-more-than-the-order-costs-now), an invoiced order's too: an overpayment is on no invoice. What only a person can give back, by a transfer or paid at a gateway with no refund, is given back by hand ([J3](#j3-money-received-by-hand-is-given-back)).

### J4. An operator sees what came back

**Where they are.** The order's page. The customer is on the phone: "where is my money?"

1. `GET /admin/orders/{id}` → `order.refunds`, oldest first, `[]` when there is none. The first six fields (`amountCents`, `currency`, `at`, `status`, `destination`, `method`) are what the customer reads on their own order, made by the same code, so both see the same refund.
2. Beside them, for the shop only: `id` and `outcome` (the attempt and its state), `source`, `reference` (what the gateway calls it), `failureReason` (its refusal, in its words), `transactionId`, `recordedByActorId`, `resolvedByActorId`.

| `source`   | The refund                                                          | Who and what                                                          |
| ---------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `GATEWAY`  | Asked for here, and the gateway said yes                            | `reference`, to quote to the gateway                                  |
| `NONE`     | The same, at a gateway that gives no reference                      | —                                                                     |
| `NOTICE`   | Made at the gateway's own site                                      | No reference: the notice names none                                   |
| `OPERATOR` | Unanswered, then decided by a person who had the reference          | `reference`, `resolvedByActorId`                                      |
| `BY_HAND`  | Given back by hand (J3)                                             | `recordedByActorId`; `transactionId`, with the bank reference and why |
| null       | Not answered, refused, decided without a reference, or store credit | `outcome` says which; it is null for store credit                     |

**If, and else.**

| What is different                                    | Answer                                 | What the person sees                   | What next                                        |
| ---------------------------------------------------- | -------------------------------------- | -------------------------------------- | ------------------------------------------------ |
| The gateway refused one                              | `status: failed`, with `failureReason` | Refused, and why                       | The customer is not shown it. Try again          |
| No answer came                                       | `status: pending`, `outcome: ERROR`    | "Unknown"                              | J2, by its `id`. The customer reads "on its way" |
| A deposit given back on an order that was never paid | Not in the list                        | The timeline, and the order's payments | —                                                |
| Recorded by hand before the core kept who            | `recordedByActorId: null`              | "By hand"                              | The audit log                                    |
| Another organisation's order                         | 404 `order.not_found`                  | Not found                              | —                                                |

**What else changes.** Nothing: a read. The list of orders has no `refunds`.

## Seen as a product

1. **Fixed (F-099, #254):** `claimOrderRefund` refuses while an `ERROR` or a `PENDING` attempt is open, so a second press cannot mark the order refunded: 409 `refund_resolution.attempt_in_flight` while the call may still be answered, `refund_resolution.attempt_unanswered` after (src/services/order/refund-claim.ts). The first caller asks before it writes its own attempt and never meets it.
2. **Fixed (F-040):** deciding an attempt writes `refund_attempt.resolve`, with the outcome, the amount and the reason.
3. **Fixed (F-100):** `answeredAt` is stamped only for an answer, not for `ERROR`, so a row never carries both `answeredAt` and `resolvedAt` (src/services/order/refund-claim.ts:489-492).
4. **Fixed (F-101):** money received by hand is given back by hand and recorded (J3). An order is `REFUNDED` only when its money is back.
5. Refund does not restock. An unsent piece is sold for ever after a refund. An operator may cancel instead, with a reason ([working an order](working-an-order.md)), and the seeded cancel of a paid order refunds first; decide whether the refund button should restock when nothing was dispatched.
6. No mail to the customer about a refund. They will call.
7. **Fixed (#254):** the queue shows a stuck `PENDING` without being asked with a number: older than 15 minutes.
8. **Partly fixed:** an order's page lists its attempts (J4). The queue still has no filter by order.
9. Whole refunds only. A goodwill part goes by the wallet ([wallet desk](../13-money/wallet-desk.md)).
10. The reach of "decide" is asked with `orders.list` (the handler's `actor`, src/controllers/order/admin-refund-attempt.controller.ts:46-55) while the door asks `orders.refund_resolve.create` (src/routes/admin/refund-attempts.routes.ts:43-45).
11. **Fixed (#254):** item 1. A decision and a late answer can no longer both give the claim back: the answer is written only on an attempt still `PENDING`, with the release, under the order's lock (`answerAttempt`, src/services/order/refund-claim.ts).

## Operations told here

J4's read is told whole in [working an order](working-an-order.md).

| Operation                                        | Journey | Scenario document                                                                                    |
| ------------------------------------------------ | ------- | ---------------------------------------------------------------------------------------------------- |
| `POST /admin/orders/{id}/refund`                 | J1      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_refund.md)                    |
| `POST /admin/orders/{id}/payments/excess-refund` | J5      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_payments_excess-refund.md)    |
| `POST /admin/orders/{id}/payments/returns`       | J3      | [scenario](../../endpoints/scenarios/admin-orders/POST_admin_orders_id_payments_returns.md)          |
| `GET /admin/refund-attempts/`                    | J2      | [scenario](../../endpoints/scenarios/admin-refund-attempts/GET_admin_refund-attempts.md)             |
| `POST /admin/refund-attempts/{id}/resolve`       | J2      | [scenario](../../endpoints/scenarios/admin-refund-attempts/POST_admin_refund-attempts_id_resolve.md) |
