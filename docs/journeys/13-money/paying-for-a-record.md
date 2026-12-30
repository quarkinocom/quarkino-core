# Paying for a record

One person pays for one thing they own: a top-up of their credit, or an order. They pick a way, are sent to a gateway or shown instructions, come back, and see whether it worked. A product has it as its own feature, apart from the checkout, so that a second kind of record can be paid for without a second payment system. All eight payer routes are marked experimental.

## Who, and what must be true first

- **Signed-in customer.** Every `/me/payments` route. A guest pays for an order through 12-buying.
- The `payments` switch is on (off by default).
- The record's kind is declared by a module: `wallet_deposit` by payments, `order` by commerce. An order may be paid only while its state is of the "pending" category and it is unpaid or part paid; what is owed is the total less applied credit less what was paid [src/modules/commerce].
- A method offered by `GET /payments/methods`, or the default provider (`payments_default_provider`).
- For the way back, the kind's own return address, else the storefront's `/payments/result`.

## The map

```mermaid
stateDiagram-v2
  [*] --> PENDING: "POST /me/payments/"
  PENDING --> CLAIMED: "receipt handed in (offline)"
  CLAIMED --> CLAIMED: "another receipt, overwrites"
  PENDING --> CONFIRMED: "gateway notice, return, or operator"
  CLAIMED --> CONFIRMED: "operator"
  PENDING --> FAILED: "gateway, operator refused, or the re-check's window ended"
  CLAIMED --> FAILED: "operator refused"
  PENDING --> CANCELLED: "payer, or gateway"
  CLAIMED --> CANCELLED: "payer"
  FAILED --> CONFIRMED: "a late gateway notice or return only"
  CANCELLED --> CONFIRMED: "a late gateway notice or return only"
  CONFIRMED --> [*]
```

## Journeys

### J1. A customer pays by card or at a gateway's page

**Where they are.** The payment step for a record they own. The amount on screen came from the record; the ways came from `GET /payments/methods` ([payment methods](payment-methods.md)).

1. They choose a way and press "Pay". The page makes one `Idempotency-Key` for this press and sends `POST /me/payments/` with `payable: {kind, id}` and `methodKey`. No amount is sent.
2. The server asks the record what is owed, checks the method and the currency, writes the attempt with a code such as `PAY-2026-000123`, and only then speaks to the gateway [src/services/payments/payment-start.service.ts].
3. 201. What is in `next` tells the page what to draw: `redirect` (leave for that address: the gateway's page, or, for a bank that takes only a posted form, the instance's own `GET /payments/redirect/{providerKey}?ref=…`, which posts the browser on; see [bank gateways](bank-gateways.md) J1), `client_secret` (draw the card form in place), `offline` (J2), `relay` (a messenger carries the invoice).
4. They pay at the gateway. For the card gateway two things then race: the gateway's notice ([notices](notices-from-outside.md)) and their browser's return. The redirecting gateways send no notice from server to server: the browser's return is their only report ([bank gateways](bank-gateways.md)).
5. Return by redirect: `GET /payments/return/{providerKey}`, or `POST /payments/return/{providerKey}` for a bank that posts the payer back with a form ([bank gateways](bank-gateways.md) J2) → the server asks the gateway itself, settles, and answers 303 to the result page with `payment=<id>&status=paid|failed|cancelled`. For the in-place card form there is no return; the page waits.
6. The result page reads `GET /me/payments/{id}` until it is not `PENDING`. That read, not the address bar, is the truth: `status=` in the address can be typed by anybody.
7. `CONFIRMED`: the page reads the record itself (the order, the deposit) and shows what it became.

**Result.** The attempt is `CONFIRMED` and, in the same transaction, the record took the money. What follows (an order moving on) comes after the commit.

**If, and else.**

| What is different                                                                                                                | Answer                                                                                                                                                                                 | What the person sees                                                                                          | What next                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown kind or record, another person's, or nothing owed                                                                        | 404 `payments.payable_not_found`                                                                                                                                                       | "Not found"; the same for all four                                                                            | Reload the record. "Already paid" looks like "never existed"                                                                                                                                                                                    |
| The record may no longer be paid                                                                                                 | 410 `payments.payable_expired`                                                                                                                                                         | Expired                                                                                                       | Begin the record again                                                                                                                                                                                                                          |
| Method disabled, trashed or its provider gone since the list                                                                     | 422 `payments.method_unavailable` (field `methodKey`)                                                                                                                                  | Error at the choice                                                                                           | Reload the ways                                                                                                                                                                                                                                 |
| Method does not take this currency                                                                                               | 422 `payments.currency_not_supported`                                                                                                                                                  | Error at the choice                                                                                           | Another way                                                                                                                                                                                                                                     |
| No method named and the default provider is not there                                                                            | 503 `payment.provider_unknown`                                                                                                                                                         | "Cannot pay now"                                                                                              | **Dead end** until an operator fixes the setting                                                                                                                                                                                                |
| The caller's address tripped `commerce.payment_attempt` (10 failed returns in an hour)                                           | 429                                                                                                                                                                                    | "Too many tries"                                                                                              | Wait; the return of a payment already made is never refused (F-260)                                                                                                                                                                             |
| Same `Idempotency-Key`, same body (double click, retry)                                                                          | The stored first answer, replayed                                                                                                                                                      | One attempt                                                                                                   | —                                                                                                                                                                                                                                               |
| Same key, other body                                                                                                             | 422 `idempotency.key_reused`                                                                                                                                                           | Error                                                                                                         | A new key per press                                                                                                                                                                                                                             |
| Same key while the first is still running                                                                                        | Waits, then 409 `idempotency.in_progress`                                                                                                                                              | Spinner, then error                                                                                           | Retry with the same key                                                                                                                                                                                                                         |
| The attempt of that key ended, replay no longer stored                                                                           | 409 `payments.already_paid` or `payments.attempt_closed`                                                                                                                               | —                                                                                                             | A new key                                                                                                                                                                                                                                       |
| No key at all, two clicks                                                                                                        | 201 twice                                                                                                                                                                              | Two open attempts, two gateway pages                                                                          | Pay one, cancel the other (J4). Both paid: the second is kept and flagged `payments.not_applied`, an operator told                                                                                                                              |
| A redirecting gateway refuses the start, or its method lacks a credential, or the amount does not convert or is out of its range | 400 `payment_gateway.gateway_refused`, `payment_gateway.gateway_unavailable` (the instance's configuration), `payment_gateway.not_configured` or `payment_gateway.amount_out_of_range` | "Cannot pay now" or an error at the choice                                                                    | The attempt was written first and is closed `FAILED`, as nothing is held for it: the record is paid by a new one. After a 502 (no answer) it stays `PENDING`. The same `Idempotency-Key` again is 409 `payments.attempt_closed`: send a new one |
| A gateway of the redirecting kit does not answer the start in 10 s, or answers no JSON                                           | 502 `payment_gateway.gateway_unavailable`                                                                                                                                              | "Try again"                                                                                                   | The same `PENDING` attempt with no reference                                                                                                                                                                                                    |
| The card gateway fails while starting                                                                                            | The gateway error's own 4xx where it carries one, else 500 (not mapped, Seen as a product 11)                                                                                          | "Try again"                                                                                                   | The same `PENDING` attempt with no reference                                                                                                                                                                                                    |
| They close the gateway's page                                                                                                    | Nothing arrives; on a redirect gateway the re-check asks the bank every 3 min (#174)                                                                                                   | `PENDING`, then `CONFIRMED` if the bank took it, or `FAILED` after 30 min (Asan Pardakht: 24 h) with a reason | Pay again or cancel; a late return still confirms a failed attempt. Card, offline and relay attempts have no expiry                                                                                                                             |
| The card is declined                                                                                                             | The attempt stays open; an order gets a "payment failed" event                                                                                                                         | The gateway's own form says so                                                                                | Another card in the same form                                                                                                                                                                                                                   |
| Return for an unknown provider, or one with no return                                                                            | 404 `payment.provider_unknown`                                                                                                                                                         | A bare error on the API's address                                                                             | **Dead end**; only a wrong link does this                                                                                                                                                                                                       |
| Return whose reference is not known, or names another provider's attempt, or the gateway does not know                           | 303, `status=cancelled`, naming no payment; nothing written                                                                                                                            | "Cancelled"                                                                                                   | Read the list of own payments                                                                                                                                                                                                                   |
| Return that carries no receipt (the payer left the bank's page, or a typed address)                                              | 303 with what it says; the attempt is closed only by the gateway's word (#338)                                                                                                         | "Cancelled" or "Failed"                                                                                       | Pay again; the re-check closes the open one ([bank gateways](bank-gateways.md) J3)                                                                                                                                                              |
| The gateway does not answer the verification in 10 s, or its answer does not say whether it was paid                             | 303 `status=pending` (#338); nothing written                                                                                                                                           | "Not known yet"                                                                                               | The attempt stays `PENDING`, and the re-check asks again                                                                                                                                                                                        |
| The record refuses the money at return                                                                                           | 303 to the failed page; flag `payments.apply_refused`                                                                                                                                  | "Failed" although the gateway took the money                                                                  | Support: the desk sees the flag                                                                                                                                                                                                                 |
| The return address opened twice, or after the notice                                                                             | 303 again, same end                                                                                                                                                                    | Same page                                                                                                     | —                                                                                                                                                                                                                                               |
| The browser session ended while away                                                                                             | The return needs no session                                                                                                                                                            | The result page then asks for sign-in                                                                         | Sign in; the payment is settled already                                                                                                                                                                                                         |
| The card gateway's notice, or a generic gateway's notice, names another amount or currency                                       | Stays `PENDING`, flag `payments.amount_mismatch`; the confirmation that later settles it clears the flag (F-532)                                                                       | Still waiting                                                                                                 | An operator is told once                                                                                                                                                                                                                        |
| A redirecting gateway's verification reports another amount                                                                      | `FAILED`, flag `payments.amount_mismatch` (#338); given back where the gateway can reverse; 303 `status=failed`                                                                        | "Failed" though money moved                                                                                   | An operator is told, and told again when the money did not go back                                                                                                                                                                              |
| Another language or right to left                                                                                                | Error text by the request's language; keys do not change                                                                                                                               | Codes such as `PAY-2026-000123` stay left to right                                                            | The page must isolate them in right-to-left text                                                                                                                                                                                                |

**What else changes.** Payer told by `payments.confirmed` (only by email, so a phone-only account hears nothing), except for a wallet top-up, which says `wallet.credited` instead. Order: see 12-buying. No audit row for a gateway's settlement.

**The re-check (#174).** A redirect gateway's attempt left `PENDING` (the bank did not answer, or the payer never came back) is asked about by the system every 3 minutes, from 2 minutes after the start until `payments_recheck_window_minutes` (30) has passed; Asan Pardakht, which settles a payment by itself after 12 hours, is asked for 24 hours, hourly after the first 30 minutes. A payment the bank confirms is settled exactly as a return settles it: compared, written once, the payer told. When the window ends without one the attempt is `FAILED` and `GET /me/payments/{id}` shows `rejectionReason` in the payer's language ("the bank did not confirm this payment in time…"); where the bank never answered at all, an operator is told too. Mellat, Saman, BitPay, PayPing and Iran Kish can only be asked with what the payer's return carried, so a payer who never came back is failed at the window's end without the bank being asked. ZarinPal is asked for the payment's state first and verified only when it says paid (#338). Card, offline and relay attempts are not re-checked.

**Order and time.** The attempt row is before the gateway call, so a notice cannot name a payment the instance has not heard of, and a refused start leaves a `FAILED` attempt behind. Notice and return, or two returns, both settle by conditional update: one writes, the other finds it done. A redirecting bank wants its verification within its own window (where documented, 10 to 30 minutes, [the gateway reference](../../payments-iran-gateways.md)) or gives the money back itself; the re-check asks inside the instance's window. If the process dies between the commit and what follows, no flag is left; a repeated notice repairs it, and nothing else does.

**Can it be taken back.** Not by the payer once confirmed. Refund: 11-order-desk.

### J2. A customer pays by bank transfer and hands in the receipt

**Where they are.** They chose an offline way; `next.kind` is `offline` and the page shows the instructions and the code.

1. They pay at their bank and come back, maybe days later: `GET /me/payments/` with `status=PENDING`, then `GET /me/payments/{id}` → `awaitingReceipt: true` with the instructions as the method has them **now**.
2. They choose a photo or a PDF: `POST /me/payments/{id}/receipt/upload`, one file, at most 10 MB → `{assetId, mimeType, originalName}`. It is private and belongs to this payment only.
3. They type the bank's reference and press "I have paid": `POST /me/payments/{id}/receipt` with `reference` (at most 200) and/or `receiptAssetId`. → `CLAIMED`.
4. The page says "being checked". `GET /me/payments/{id}` later shows `CONFIRMED`, or `FAILED` with `rejectionReason` and `failure`.

**Result.** The payment waits in [the review queue](payment-review.md). The record has not changed yet.

**If, and else.**

| What is different                                                          | Answer                                                                    | What the person sees               | What next                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------- |
| No file in the upload                                                      | 400 `media.file_required`                                                 | —                                  | Choose one                                                                      |
| Too large                                                                  | 413 `media.file_too_large`                                                | "Over 10 MB"                       | Smaller photo                                                                   |
| Not an image or PDF, or the content does not match its name                | 415 or 422 of the media policy                                            | —                                  | Another file                                                                    |
| Neither reference nor file                                                 | 422 `payment.receipt_required`                                            | —                                  | One of the two                                                                  |
| File is another payment's, another person's, already used, or no such file | 422 `payment.receipt_asset_not_found`: one answer for all four            | "Receipt not found"                | Upload again                                                                    |
| The payment is online, or already decided                                  | 409 `payments.not_awaiting_receipt`                                       | Refused                            | Nothing to do                                                                   |
| Its method was trashed or its key renamed since                            | 200: the receipt is taken, and the payment keeps its instructions (F-168) | "Being checked"                    | —                                                                               |
| Second press with the same file                                            | 422 `payment.receipt_asset_not_found`: the file is spent                  | An error for something that worked | Read the payment: it is `CLAIMED`                                               |
| Handing in a better photo while `CLAIMED`                                  | 200; overwrites, and the **omitted** half is erased                       | Looks fine                         | The first reference is gone if only a file was sent; the desk is not told again |
| Network lost during upload                                                 | Nothing, or a stray private file                                          | —                                  | Upload again                                                                    |
| Refused by the desk                                                        | `FAILED` with the reason; email `payments.rejected`                       | The reason in the desk's words     | A new payment (J1); this one cannot be claimed again                            |
| Another person's payment                                                   | 404 `payments.payment_not_found`                                          | Not found                          | —                                                                               |

**What else changes.** Operators are told `payments.receipt_submitted`, once per payment. The file goes through the media scan.

**Order and time.** If the desk decides between opening the form and the press, the press meets 409.

**Can it be taken back.** Withdraw with J4. The file is not deleted by that.

### J3. A customer looks for a payment they made last month

**Where they are.** "My payments".

1. `GET /me/payments/` (newest first, by cursor: `items`, `nextCursor`, `limit`), narrowed by `status` and `kind`.
2. They open one: `GET /me/payments/{id}` → code, amount, way, what it was for, times of each step, the reason if it was refused: an operator's own words, or, for an attempt the re-check closed, a sentence in the request's language (#174). `failure`, there and in the list, is null while the payment is open and once it is paid; else why it ended without paying, as an order's `lastPayment.failure` says it: `reasonKey` (`declined`, `abandoned`, `expired`, `no_answer`, `under_review`, `refused_by_shop`, `not_started`, `withdrawn`), its sentence in `reason`, and the operator's words in `rejectionReason`. A wallet's top-up says it nowhere else.

**Result.** Enough to quote the code to support. No bank reference and no receipt is given back.

**If, and else.**

| What is different               | Answer                                                           | What the person sees                                  | What next                                                                                  |
| ------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Never paid                      | 200, empty                                                       | The page's own empty text                             | —                                                                                          |
| A cursor that was altered       | 400                                                              | —                                                     | Start at the first page                                                                    |
| Method renamed or trashed since | 200; the method is still named and its instructions kept (F-168) | "Transfer to our account" as before                   | —                                                                                          |
| A renewal of a membership       | Not here: renewal writes no payment                              | The money left their card and this list does not know | The membership's `renewals` and its invoice, see [memberships](memberships-and-renewal.md) |
| A refund                        | Not here: only money coming in                                   | Nothing                                               | The order's page                                                                           |

**What else changes.** Nothing. Answers are private and not stored by caches.

**Order and time.** A new payment while paging appears at the top, never as a repeat.

**Can it be taken back.** —

### J4. A customer changes their mind

**Where they are.** An open payment.

1. "Withdraw" → `POST /me/payments/{id}/cancel` → 200 `CANCELLED`. The record is told: an order can be paid again, a top-up closes when it has no other open attempt.
2. They start again with another way: J1.

**Result.** `CANCELLED` here. The gateway was **not** told.

**If, and else.**

| What is different                        | Answer                             | What the person sees       | What next                                                                       |
| ---------------------------------------- | ---------------------------------- | -------------------------- | ------------------------------------------------------------------------------- |
| Already cancelled                        | 200                                | Same                       | —                                                                               |
| Confirmed or failed meanwhile            | 409 `payments.not_cancellable`     | "Cannot be withdrawn"      | Reload                                                                          |
| They then pay in the gateway's other tab | The notice reopens it: `CONFIRMED` | "Cancelled" becomes "paid" | If they also paid again, the second is flagged `payments.not_applied`           |
| They had handed in a receipt             | 200: `CLAIMED` → `CANCELLED`       | Withdrawn                  | Money already sent by bank has no row in the queue: **dead end** for that money |
| Another's                                | 404 `payments.payment_not_found`   | Not found                  | —                                                                               |

**What else changes.** No message to the operators, so a claimed receipt simply leaves their queue.

**Order and time.** Cancel and confirm race: one conditional update wins; the other is 409 or an ordinary settled payment.

**Can it be taken back.** Only by a gateway's late confirmation.

## Seen as a product

1. **Fixed (F-165, #257):** nothing overwrites what the payer gave: not a gateway notice that names no `bankRef`, not the desk's refusal (see [notices](notices-from-outside.md) and [review](payment-review.md)), and not their own second proof, which replaces the half it carries and leaves the other (src/services/payments/payment-receipt.service.ts).
2. **Fixed (F-167):** src/repositories/payments/payment-transaction.repository.ts — the number in the code comes from a database sequence (`payment_transactions_tracking_seq`), started above every code already issued. Attempts started together each get their own; the code keeps its form `PAY-<year>-<six digits>`, and the number no longer starts again each year.
3. **Partly fixed (#174):** a redirect gateway's abandoned `PENDING` is closed by the re-check after its window, and a late notice still reopens it. Card (Stripe), offline and relay attempts are still never closed: a person with ten abandoned card attempts has ten open ones.
4. Cancel does not tell the gateway (checked). A double payment is found by an operator, not prevented.
5. Withdrawing a **claimed** receipt should at least leave a mark for the desk: the payer says money was sent.
6. `payments.confirmed` and `payments.rejected` go by email only and their built-in text is English (checked). A phone-only payer learns of a refusal only by looking.
7. "Nothing owed" and "not yours" are the same 404. Right against strangers; for the owner it would help to say "already paid".
8. The result page cannot tell "apply refused" from "declined" (both `status=failed`), though in one the money was taken (checked).
9. Starting a payment has no rate limit of its own, but it is refused with 429 once the caller's address trips `commerce.payment_attempt`, which only failed redirect returns count (F-260, `src/routes/payments/me-payments.routes.ts`); each start may still open a gateway session.
10. After a refusal the payer must start a new payment and upload again. Consider letting the desk send it back instead of failing it.
11. **Fixed (#341):** a card start that Stripe fails is answered as the other gateways' are: 502 `payment_gateway.gateway_unavailable` where it does not answer or cannot serve, 400 `payment_gateway.gateway_refused` where it refuses, 400 `payment_gateway.gateway_unavailable` for a key that is missing or not accepted (`answered`, src/services/payments/providers/stripe.provider.ts). It was a 500. The attempt stays `PENDING` with no reference, as theirs does. Not alike: Stripe is given no time limit of ours, the others 10 seconds.

## Operations told here

| Operation                               | Journey    | Scenario document                                                                    |
| --------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `POST /me/payments/`                    | J1         | [scenario](../../endpoints/scenarios/payments/POST_me_payments.md)                   |
| `GET /me/payments/`                     | J2, J3     | [scenario](../../endpoints/scenarios/payments/GET_me_payments.md)                    |
| `GET /me/payments/{id}`                 | J1, J2, J3 | [scenario](../../endpoints/scenarios/payments/GET_me_payments_id.md)                 |
| `POST /me/payments/{id}/cancel`         | J4         | [scenario](../../endpoints/scenarios/payments/POST_me_payments_id_cancel.md)         |
| `POST /me/payments/{id}/receipt`        | J2         | [scenario](../../endpoints/scenarios/payments/POST_me_payments_id_receipt.md)        |
| `POST /me/payments/{id}/receipt/upload` | J2         | [scenario](../../endpoints/scenarios/payments/POST_me_payments_id_receipt_upload.md) |
| `GET /payments/return/{providerKey}`    | J1         | [scenario](../../endpoints/scenarios/payments/GET_payments_return_providerKey.md)    |
