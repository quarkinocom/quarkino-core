# Payment review

A person in the back office looks at a receipt and says "the money is here" or "it is not". It is the human half of a payment, and also the place where money that arrived and could not be used is found.

## Who, and what must be true first

- **Reviewer** with `payments.list` (see) and `payments.process` (decide); capability `payments:review`, held by developer, super admin and the fulfilment role.
- **Order desk** without it: `orders.list` sees and `orders.create` decides, for payments of orders only, inside their organisation's reach.
- Screen "Payments to review", `/commerce/payment-transactions`. No switch gates it: the queue works with `payments` off.
- **Whose payments (#222).** A payment carries the organisation of what it pays for. An operator of one organisation sees, counts, opens and decides that organisation's only. A wallet's top-up belongs to none, so it is the instance's: seen and decided by whoever acts in the instance's own organisation, or holds the permission for every organisation. An instance with one organisation is as before.

## The map

```mermaid
flowchart TD
  Q["Queue, newest first"] --> O["Open one row"]
  O --> R{"Receipt file?"}
  R -->|"yes"| F["Download it"]
  R -->|"no or failed its scan"| N["404 payments.receipt_not_found"]
  F --> D{"Decide"}
  N --> D
  D -->|"confirm"| A{"May this operator move the record?"}
  A -->|"no"| X["403, nothing written"]
  A -->|"yes"| C["CONFIRMED with the row's own amount"]
  D -->|"reject with a reason"| J["FAILED, payer told"]
  C --> T{"Did the record take it?"}
  T -->|"yes"| OK["Done"]
  T -->|"no"| FL["Flag: not_applied or follow_up_failed"]
  FL -->|"confirm again"| T
```

## Journeys

### J1. A reviewer clears the morning's transfers

**Where they are.** The queue.

1. `GET /admin/payments/transactions?status=CLAIMED` (or `?orderId=` for one order's payments, `?kind=&relatedId=` for one payable's) → rows: code, amount and currency, payer, what it is for, provider, when claimed, any flag, and the reason a closed attempt carries (an operator's words as written; the re-check's, #174, in the operator's language). `?opsFlag=payments.recheck_unresolved` lists the attempts the re-check closed with no answer from the bank: "Confirm" asks the bank once more and its answer settles it (paid: 200; not paid: 409 `payment.gateway_not_confirmed`, and it leaves this list; still silent: 502 `payment_gateway.gateway_unavailable`, nothing changed), and "Reject" says it was looked up in the gateway's panel and only takes the mark off. Newest first; narrowed by code (part of it), provider, kind, amount from and to, dates, or `q` (code, gateway reference, bank reference); sorted by `createdAt`, `amount` or `status`.
2. They open a row. There is no call for one transaction: the row of the list is all there is.
3. They open the file: `GET /admin/payments/transactions/{id}/receipt` → a download, never a page drawn in the panel (attachment, no type sniffing, sandboxed). Each read writes an audit row `payment_receipt.opened`; when it cannot be written, 503 `payments.receipt_not_recorded` and none of the file: try again.
4. They compare it with the bank's statement. The statement is not here; the amount is.
5. "Confirm" → `POST /admin/payments/transactions/{id}/confirm` → 200 with the row `CONFIRMED`. The amount is the row's own: an operator cannot confirm "some of it".
6. Next row. One at a time; there is no confirming of many.

**Result.** The record took the money: an order moved on, or a wallet was credited.

**If, and else.**

| What is different                                                                           | Answer                                                                     | What the person sees                            | What next                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nothing waiting                                                                             | 200, empty                                                                 | Empty queue                                     | —                                                                                                                                                     |
| `status` not one of the five                                                                | 400                                                                        | —                                               | —                                                                                                                                                     |
| They want "anything flagged"                                                                | `opsFlag` takes one exact value                                            | Seven searches                                  | —                                                                                                                                                     |
| No file was sent (reference only), or the file failed its scan                              | 404 `payments.receipt_not_found`                                           | No file; the two look the same                  | Judge by the reference                                                                                                                                |
| Unknown id, another organisation's payment, or a top-up for an operator of one organisation | 404 `payment.transaction_not_found`                                        | Not found                                       | —                                                                                                                                                     |
| A kind that has its own desk and they are not of it                                         | 403 `auth.you_do_not_have_permission_to`                                   | The row is not in their list in the first place | Ask its desk                                                                                                                                          |
| They may not make the order's "paid" move                                                   | 403 before anything is written                                             | Refused                                         | Someone who may                                                                                                                                       |
| Failed or cancelled meanwhile                                                               | 409 `payment.not_confirmable`                                              | —                                               | Ask the payer to start again                                                                                                                          |
| Already confirmed (second click, a colleague)                                               | 200; retries what followed if that had failed                              | Same row                                        | —                                                                                                                                                     |
| A colleague rejects between their reading and press                                         | 200 or 409 by order; the body holds the real state                         | Read `status` in the answer, not the code       | —                                                                                                                                                     |
| The record refuses (say, over the wallet's ceiling)                                         | The record's own 4xx; row as it was, `payments.apply_refused`              | The refusal in words                            | Fix the cause, confirm again                                                                                                                          |
| What followed failed                                                                        | 5xx or the record's error; row is `CONFIRMED`, `payments.follow_up_failed` | An error though the money is confirmed          | Confirm again                                                                                                                                         |
| Nothing left to pay (a second payment for one order)                                        | 200, `CONFIRMED`, `payments.not_applied`                                   | Confirmed and flagged                           | Refund by hand: **dead end** in the panel, nothing here sends it back                                                                                 |
| A `PENDING` **online** attempt no gateway confirmed                                         | 409 `payment.gateway_not_confirmed` (#338)                                 | Refused                                         | Look it up at the gateway; the re-check settles what it confirms. One flagged `payments.amount_mismatch` or `payments.apply_refused` can be confirmed |
| An outgoing attempt (a refund on its way back)                                              | 409 `payment.outgoing_not_confirmable` (F-169)                             | Refused                                         | The refund's own answer settles it                                                                                                                    |
| Session ended                                                                               | 401                                                                        | Sign in                                         | Nothing was written                                                                                                                                   |

**What else changes.** Audit `payment_transaction.confirmed`, written only by the call that settled the attempt: not on a repeated press, not by the loser of a race (F-531). Payer told `payments.confirmed` or `wallet.credited`. What an order does: 11-order-desk.

**Order and time.** The check "may you move it" comes before writing; the record takes the money in the same transaction as the state; what follows comes after.

**Can it be taken back.** No. `CONFIRMED` is final; only a refund of the record.

### J2. A reviewer refuses a receipt

**Where they are.** A row whose file is a screenshot of something else.

1. "Reject", a reason the payer will read → `POST /admin/payments/transactions/{id}/reject` with `reason`.
2. 200, `FAILED`.

**Result.** The payer's page shows the reason, and they get `payments.rejected` by email when they have one.

**If, and else.**

| What is different                                 | Answer                                | What the person sees                           | What next |
| ------------------------------------------------- | ------------------------------------- | ---------------------------------------------- | --------- |
| No reason, or over 300, for anything but an order | 422 `payments.reject_reason_required` | Field error                                    | Write one |
| No reason for an order                            | 200                                   | Payer sees a refusal with no cause             | —         |
| Over 500                                          | 400                                   | —                                              | —         |
| Rejected already                                  | 200; the **first** reason stays       | The second reason typed is not kept on the row | —         |
| Confirmed or withdrawn                            | 409 `payment.not_rejectable`          | —                                              | —         |
| Reason in another language than the payer's       | Sent as typed                         | The payer reads the operator's language        | —         |

**What else changes.** Audit `payment_transaction.rejected` with the reason, only by the call that settled it (F-531). The reason is kept in the attempt's `reason` only; the bank reference the payer gave stays. An order becomes payable again; a top-up closes when no attempt is open.

**Order and time.** An operator's "confirm" cannot reopen it; a gateway's notice can.

**Can it be taken back.** No. The payer starts a new payment: for an order paid by transfer, sending it again opens a new attempt (201), and each method is its own attempt (12-buying).

### J3. An operator hunts money that went nowhere

**Where they are.** A message says `payments.amount_mismatch` or `payments.needs_review` with a code.

1. `GET /admin/payments/transactions?trackingCode=PAY-2026-000123`.
2. `payments.amount_mismatch`: still open; the card gateway's or a generic gateway's notice named another amount or currency (a redirecting bank's mismatch is `FAILED` with the flag, and cannot be confirmed: [bank gateways](bank-gateways.md)). They look at the gateway, then confirm (which takes the **row's** amount as true) or reject.
3. `payments.follow_up_failed`: confirm again.
4. `payments.not_applied`, `payments.second_charge`, `payments.charge_reused`: the money is real and unused. They refund at the gateway.
5. `payments.disputed`: the payer disputed the charge with their bank. They answer it at the gateway. `payments.dispute_lost`: the money is back with the payer; what it bought stays until somebody takes it back (#338).

**Result.** Either settled or refunded outside.

**If, and else.**

| What is different                                 | Answer                                                     | What the person sees    | What next                        |
| ------------------------------------------------- | ---------------------------------------------------------- | ----------------------- | -------------------------------- |
| They refunded outside                             | Nothing to press                                           | The flag stays          | **Dead end**: no "resolved" mark |
| `payments.kind_undeclared` (a module was removed) | Only a log line, no message                                | Nobody looks            | Search by that flag              |
| A second cause on the same row                    | The flag holds one value                                   | The first cause is gone | The log                          |
| Mismatch later confirmed rightly                  | The confirmation clears `payments.amount_mismatch` (F-532) | A settled row, no flag  | —                                |

**What else changes.** —

**Order and time.** Operators are told once per cause.

**Can it be taken back.** —

## Seen as a product

1. **Fixed (F-169, #338):** `confirmInReach` in src/services/payments/payment-settlement.service.ts — an outgoing attempt is 409 `payment.outgoing_not_confirmable`, and an open online attempt no gateway confirmed is 409 `payment.gateway_not_confirmed`. A receipt, and an attempt a gateway spoke of (`payments.amount_mismatch`, `payments.apply_refused`), are the desk's to decide.
2. **Fixed (F-165):** src/services/payments/payment-settlement.service.ts — a rejection writes its reason to the attempt's `reason` and leaves the payer's bank reference.
3. **Fixed (F-531):** the desk's confirm and reject say whether this call settled the attempt (`changed`), and only that call writes the audit row; a repeat or the loser of a race writes none, and the answer is unchanged (`src/controllers/payments/offline-payment.controller.ts`).
4. **Fixed (F-532):** the confirmation that settles an attempt clears `payments.amount_mismatch` as it clears `payments.apply_refused` (`src/services/payments/payment-settlement.service.ts`, `settle`).
5. No single-transaction read: a link in a message cannot open a row (checked).
6. No "resolved" for a flag and no "any flag" filter (checked). This queue is the only place these are seen, and it cannot be emptied.
7. Refund of a wallet top-up or an unapplied payment has no button anywhere (checked for this folder).
8. A failed scan and "no file" are one 404. A reviewer should know a file existed and was dangerous.
9. No claim on a row by a reviewer: two people do the same work. A lock is not needed; "being looked at by" would do.

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                   |
| ------------------------------------------------ | ------- | --------------------------------------------------------------------------------------------------- |
| `GET /admin/payments/transactions`               | J1, J3  | [scenario](../../endpoints/scenarios/admin-payments/GET_admin_payments_transactions.md)             |
| `GET /admin/payments/transactions/{id}/receipt`  | J1      | [scenario](../../endpoints/scenarios/admin-payments/GET_admin_payments_transactions_id_receipt.md)  |
| `POST /admin/payments/transactions/{id}/confirm` | J1, J3  | [scenario](../../endpoints/scenarios/admin-payments/POST_admin_payments_transactions_id_confirm.md) |
| `POST /admin/payments/transactions/{id}/reject`  | J2      | [scenario](../../endpoints/scenarios/admin-payments/POST_admin_payments_transactions_id_reject.md)  |
