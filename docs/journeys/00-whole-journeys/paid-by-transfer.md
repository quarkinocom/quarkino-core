# A purchase by bank transfer, with the receipt's review

The same order as a card's, and a person where the gateway was. It takes days instead of seconds, and the
order's clock was written for seconds; since F-104 it stops for a receipt that waits.

## Who, and what must be true first

- **Buyer**, signed in or a guest with the cookie, with an unpaid order.
- **Reviewer**: `payments` list and review permissions, and the power to make the order's "paid" move; has
  the bank's statement open in another window, because it is not here.
- An offline [payment method](../13-money/payment-methods.md) whose description tells where to pay. It is
  written in one language and shown to everybody in it.

## The walk in one picture

```mermaid
sequenceDiagram
  participant B as Buyer
  participant A as API
  participant K as Bank
  participant W as Worker
  participant R as Reviewer
  participant I as Inbox
  B->>A: "POST /checkout/{orderId}/offline-payment"
  A-->>B: tracking code, amount, where to pay
  B->>K: transfer with the code
  B->>A: "POST .../receipt/upload, then .../receipt"
  A->>W: payments.receipt_submitted, once
  W->>R: a receipt waits
  Note over A,W: the sweep no longer cancels an order whose receipt waits
  R->>A: "GET /admin/payments/transactions?status=CLAIMED"
  R->>A: "GET /admin/payments/transactions/{id}/receipt"
  R->>K: compares with the statement
  alt it is there
    R->>A: "POST .../confirm"
    A->>A: settle_payment, as for a card
    W->>I: order.confirmation
  else it is not
    R->>A: "POST .../reject (reason)"
    W->>I: payments.rejected
  end
```

## The walk

1. **The buyer chooses "bank transfer"** from `GET /checkout/payment-methods?currency=…` and sends
   `POST /checkout/{orderId}/offline-payment` → 201 with the tracking code, the amount, the instructions
   ([paying an order](../12-buying/paying-an-order.md) J3). The page should show the code large, and the
   hour at which the order ends: the instructions do not know it.
2. **They pay at their bank**, the code as the reference. Nothing here sees it.
3. **They hand in proof**: upload a photo or PDF (up to 10 MB, one use), then the receipt with a reference,
   a file or both → `CLAIMED`. The file is scanned like every upload; one that fails the scan is "not found"
   to the reviewer.
4. **The order waits.** It is still "waiting for payment" for the buyer and the desk, but the unpaid sweep and
   the buyer's own cancel are refused while a receipt waits (`order.cancel_receipt_waiting`, F-104).
5. **The reviewer's morning** ([payment review](../13-money/payment-review.md) J1): the queue, one row, the
   file as a download, the statement beside it. **Confirm** takes the row's whole amount; there is no "part".
6. **Confirmed** → the move of a [card payment](paid-online.md), step 4: pieces, code, invoice, membership,
   mail. Audit `payment_transaction.confirmed`, by the call that settled it only (F-531).
7. **Refused** → the reason in words the buyer will read, in the reviewer's language, as `payments.rejected`
   by mail. Audit `payment_transaction.rejected`, by the call that settled it only. The order waits on.
8. **After a refusal** the buyer can send the transfer again (201, a new attempt with a new code), pay by card,
   or, signed in, use [their payments page](../13-money/paying-for-a-record.md) (F-105).

## Decision points

- **The reviewer sees the money but the order is cancelled** (the sweep was faster): confirming gives
  `CONFIRMED` with `payments.not_applied`. The money is real and unused; give it back at the bank and make
  a new order at [the desk](../11-order-desk/starting-a-draft.md), or ask the buyer to buy again.
- **Less came than is owed**: do not confirm. Reject with a reason, or write the part down at
  [the desk](../11-order-desk/taking-the-money.md) J3, which takes parts and knows no receipt.
- **More came**: confirm; the surplus has no place here.
- **Cash at the counter**: not this walk; the desk's J3.

## Where it breaks off, and how it is picked up

| Where                                                | What is left                                                                                   | How to go on                                                                                                          |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The buyer leaves after step 1                        | An attempt and an order on the clock                                                           | Press again: the same code, 201                                                                                       |
| They choose a second transfer method                 | An attempt of its own (F-105)                                                                  | Pay into the one chosen last                                                                                          |
| They start a transfer, then a card, then the receipt | The receipt looks at the card's attempt: 404                                                   | Dead end until the card is dropped                                                                                    |
| The upload was lost                                  | The file is spent or not                                                                       | Send the reference alone: 200                                                                                         |
| Uploaded as a guest, then signed in                  | 422, "receipt not found"                                                                       | Upload again                                                                                                          |
| 48 hours pass, the receipt not yet handed in         | Order cancelled, pieces on the shelf, `order.cancelled`                                        | Whether a receipt can still be handed in then is _unverified_; confirming one gives `payments.not_applied`            |
| 48 hours pass, a receipt waiting                     | The sweep is refused (`order.cancel_receipt_waiting`, F-104): the order waits for the reviewer | Confirm or reject                                                                                                     |
| A Friday evening                                     | Everything until Sunday, often too late                                                        | Read the queue twice a day, or lengthen the cancel move's timer in [the workflow](../11-order-desk/order-workflow.md) |
| Two reviewers                                        | One wins; the other's answer holds the real state                                              | Read `status` in the answer, not the code                                                                             |
| What followed the confirm failed                     | `CONFIRMED` with `payments.follow_up_failed`                                                   | Confirm again: it repeats only what failed                                                                            |

## What others see at the same moment

- **Other buyers**: taken until the 48th hour, then free if no receipt was handed in; with a receipt waiting the
  order is not cancelled (whether its stock holds run out on their own clock is _unverified_).
- **Desk**: `pending_payment`, with an event "receipt submitted" in the order's story and no column for it.
- **Operations**: one message per attempt, when the first receipt comes.
- **Wallet and membership payers** stand in the same queue ([paying for a record](../13-money/paying-for-a-record.md)).

## Hand-overs

Buyer → bank (outside) → buyer (the proof) → reviewer (queue and a mail) → worker → buyer. The weak joint is
the third: the sweep does not know a person has been asked.

## Seen as a product

1. **Fixed (F-104):** the cancel guard `guard.payment_unsettled` refuses an order whose receipt waits
   (`order.cancel_receipt_waiting`) or that holds a deposit (`order.cancel_deposit_held`), so the clock stops at
   `CLAIMED` (`src/services/order/workflow/effects.ts:171-191`).
2. **Fixed (F-105):** a refused transfer can be sent again as a new attempt, so "wrong photo" is answered with
   the right one on a new code; the refused attempt itself still cannot be claimed again.
3. [13-money](../13-money/payment-review.md) J2 and the order's transfer door now agree: after a refusal the
   payer starts a new payment.
4. The reviewer has no statement, no "part", no "more", no bulk and no way to reach the order in one press.
