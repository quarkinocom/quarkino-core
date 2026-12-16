# A purchase by bank transfer, with the receipt's review

The same order as a card's, and a person where the gateway was. It takes days instead of seconds, and the
order's clock was written for seconds. This is the walk in which honest buyers lose most.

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
  Note over A,W: the order's 48 hours go on running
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
4. **The order does not know.** It is still "waiting for payment" for the buyer, the desk and the sweep.
5. **The reviewer's morning** ([payment review](../13-money/payment-review.md) J1): the queue, one row, the
   file as a download, the statement beside it. **Confirm** takes the row's whole amount; there is no "part".
6. **Confirmed** → the move of a [card payment](paid-online.md), step 4: pieces, code, invoice, membership,
   mail. Audit `PaymentTransactionConfirmed`.
7. **Refused** → the reason in words the buyer will read, in the reviewer's language, as `payments.rejected`
   by mail. Audit `PaymentTransactionRejected`. The order waits on.
8. **After a refusal** the buyer can pay by card, or, signed in, by
   [their payments page](../13-money/paying-for-a-record.md). The transfer door itself is closed for this
   order: 409 `payments.attempt_closed`, for ever.

## Decision points

- **The reviewer sees the money but the order is cancelled** (the sweep was faster): confirming gives
  `CONFIRMED` with `payments.not_applied`. The money is real and unused; give it back at the bank and make
  a new order at [the desk](../11-order-desk/starting-a-draft.md), or ask the buyer to buy again.
- **Less came than is owed**: do not confirm. Reject with a reason, or write the part down at
  [the desk](../11-order-desk/taking-the-money.md) J3, which takes parts and knows no receipt.
- **More came**: confirm; the surplus has no place here.
- **Cash at the counter**: not this walk; the desk's J3.

## Where it breaks off, and how it is picked up

| Where                                                | What is left                                                                          | How to go on                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| The buyer leaves after step 1                        | An attempt and an order on the clock                                                  | Press again: the same code, 201                                                                                       |
| They choose a second transfer method                 | The **first** attempt with the **second's** text                                      | Pay into B, be reviewed as A. Tell the reviewer by hand                                                               |
| They start a transfer, then a card, then the receipt | The receipt looks at the card's attempt: 404                                          | Dead end until the card is dropped                                                                                    |
| The upload was lost                                  | The file is spent or not                                                              | Send the reference alone: 200                                                                                         |
| Uploaded as a guest, then signed in                  | 422, "receipt not found"                                                              | Upload again                                                                                                          |
| 48 hours pass                                        | Order cancelled, pieces on the shelf, `order.cancelled`; the claim still in the queue | The reviewer finds it, as above                                                                                       |
| A Friday evening                                     | Everything until Sunday, often too late                                               | Read the queue twice a day, or lengthen the cancel move's timer in [the workflow](../11-order-desk/order-workflow.md) |
| Two reviewers                                        | One wins; the other's answer holds the real state                                     | Read `status` in the answer, not the code                                                                             |
| What followed the confirm failed                     | `CONFIRMED` with `payments.follow_up_failed`                                          | Confirm again: it repeats only what failed                                                                            |

## What others see at the same moment

- **Other buyers**: taken until the 48th hour, then free, **while the buyer's money is in the bank**.
- **Desk**: `pending_payment`, with an event "receipt submitted" in the order's story and no column for it.
- **Operations**: one message per attempt, when the first receipt comes.
- **Wallet and membership payers** stand in the same queue ([paying for a record](../13-money/paying-for-a-record.md)).

## Hand-overs

Buyer → bank (outside) → buyer (the proof) → reviewer (queue and a mail) → worker → buyer. The weak joint is
the third: the sweep does not know a person has been asked.

## Seen as a product

1. **The clock should stop at `CLAIMED`.** The guard that could do it asks only for `PAID`
   ([paying an order](../12-buying/paying-an-order.md), **Found** 2). Until then the owner's remedy is a
   longer timer for everybody.
2. A refusal is final for the method and not for the buyer's intent: the commonest refusal is "wrong
   photo", and it cannot be answered with the right one (**Found** 3 there).
3. [13-money](../13-money/payment-review.md) J2 says that after a refusal "the payer starts a new payment";
   for an order's transfer door 12 shows that they cannot. Both are right about their own door.
4. The reviewer has no statement, no "part", no "more", no bulk and no way to reach the order in one press.
