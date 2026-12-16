# A purchase paid online, with every way it fails

The buyer presses "Pay", the money moves in another company, and somewhere between the two the order
becomes paid. One rule carries the design: **the gateway's word decides, the browser only looks**. The
failures are listed whole, because each of them is somebody's telephone call.

## Who, and what must be true first

- **Buyer**: the order's owner; the guest whose cookie made it; anybody signed in with the order's email;
  or the holder of a [payment link](../11-order-desk/taking-the-money.md).
- **Order** waiting for payment, within its 48 hours, something still due. Switch `payments`; a default
  provider that takes the order's currency. `POST /checkout/{orderId}/pay` takes **no method**: a buyer
  cannot choose between two online ones.
- **Gateway**: knows our notice address and shares its secret. **Worker**: running, or nobody is mailed.

## The walk in one picture

```mermaid
sequenceDiagram
  participant B as Buyer
  participant A as API
  participant G as Gateway
  participant W as Worker
  participant D as Desk
  participant I as Inbox
  B->>A: "POST /checkout/{orderId}/pay"
  A->>G: start an attempt
  A-->>B: card form secret, or a redirect address
  B->>G: card, the bank's question
  G->>A: "notice: POST /webhooks/stripe or /webhooks/payment/{providerKey}"
  A->>A: "settle_payment, in one transaction"
  A-->>G: 200
  A->>W: after the commit
  W->>I: order.confirmation
  W->>D: order.paid.ops
  B->>A: "back: GET /payments/return/{providerKey} or /checkout/return/{providerKey}"
  B->>A: "GET /me/orders/{id}, until it says paid"
```

## The walk

1. **Press.** `POST /checkout/{orderId}/pay`, with `{storeCard: true}` when a membership should renew
   from this card. 200 with a client secret (form in the page) or a redirect address
   ([paying an order](../12-buying/paying-an-order.md) J1). A second press at a card gateway resumes the
   same attempt; at a redirect gateway it starts another.
2. **The bank.** The order says "waiting for payment" to everybody. There is no state "at the bank".
3. **The notice** ([notices from outside](../13-money/notices-from-outside.md) J1, J2): signature over the
   raw body, the event's id written before anything else, amount and currency compared with the attempt.
4. **Settlement** ([order workflow](../11-order-desk/order-workflow.md)), one transaction, in this order
   [src/services/order/workflow/default-workflow.ts:183-216]: the wallet's hold taken, the order marked
   paid, the pieces sold, the code's use counted and confirmed, the invoice issued, a membership begun.
5. **After the commit**: the confirmation to the buyer in the order's language, `order.paid.ops` to staff,
   download rights, the kept card, `commerce.order.stateChanged` to [webhooks](../14-messaging/webhooks.md).
   A failure here is logged and nothing is undone.
6. **The return.** `GET /payments/return/{providerKey}` asks the gateway itself, settles, and sends the
   browser on (303). `GET /checkout/return/{providerKey}` answers **bare JSON** to a person. Which of them
   the gateway was given is configuration.
7. **The page reads the order** until it is paid. That read is the truth.
8. The basket is still there. Nothing empties it; a read drops the pieces that are sold now
   ([cart](../12-buying/cart.md), [checkout](../12-buying/checkout.md)).

## Every way it fails

### Before the money moves

| What happens                                | Answer                                       | What the buyer sees           | How it goes on                                                                                    |
| ------------------------------------------- | -------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------- |
| Paid, cancelled, or nothing due             | 409 `checkout.order_not_payable`             | One sentence for three truths | Read the order                                                                                    |
| The guest's cookie is gone                  | 404 `order.not_found`                        | "No such order"               | Sign in with the same email; a link from the shop                                                 |
| Currency not taken                          | 409 `payment_gateway.currency_not_supported` | Cannot pay                    | [Transfer](paid-by-transfer.md), if offered; else dead end                                        |
| Provider not set up                         | 503 `payment.provider_unknown`               | Cannot pay                    | Developer                                                                                         |
| Declined                                    | Notice; the attempt stays open               | Another card                  | Same form                                                                                         |
| Cancelled at the gateway, or the tab closed | `cancelled`, or nothing                      | Unpaid order                  | "Pay now" from the order; [a reminder](../14-messaging/reminders.md), if the owner switched it on |
| Pressed more than 20 times a minute         | 429                                          | Wait                          | —                                                                                                 |

### After the money moved

| What happens                                  | What is true                                                       | What the buyer sees           | Who picks it up                                                           |
| --------------------------------------------- | ------------------------------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------- |
| Browser died                                  | Paid by the notice                                                 | A mail                        | Nobody needs to                                                           |
| Notice late                                   | Waiting                                                            | "Waiting"                     | The return by `/payments/return` settles; `/checkout/return` only reports |
| Notice twice                                  | Paid once                                                          | —                             | —                                                                         |
| Signing secret missing, or wrong              | All card payments wait (503, 400 to the gateway)                   | "Waiting"                     | Developer; the gateway repeats                                            |
| The process died while handling               | The event's id is claimed; the repeat does nothing                 | Spinner for good, though paid | Nothing by machine: a redirect return, or an operator's confirm           |
| Another amount or currency                    | Not paid; `payments.amount_mismatch` to staff                      | "Waiting"                     | [Review](../13-money/payment-review.md) J3                                |
| Two tabs of a redirect gateway, both paid     | Paid once; the second kept and flagged                             | Two charges                   | Review J3; refund at the gateway                                          |
| The order was cancelled meanwhile             | Confirmed, flagged `payments.not_applied`; `payments.needs_review` | A cancelled order, money gone | Review J3. **The buyer is told by nobody**                                |
| The hold ended, the piece was sold to another | Paid without a piece; nothing flagged                              | "Thank you"                   | Nobody. [Paying an order](../12-buying/paying-an-order.md), **Found** 1   |
| The invoice could not be made                 | Paid, no invoice                                                   | No invoice                    | The first read of it ([invoices](../12-buying/invoices.md))               |
| Download rights failed                        | Paid, no file                                                      | No file                       | No retry (_unverified_ in [downloads](../12-buying/downloads.md))         |
| A holder bought the same membership again     | Paid, refused                                                      | No second term                | [Memberships](../13-money/memberships-and-renewal.md)                     |
| The mail failed                               | Paid                                                               | Nothing                       | [Delivery log](../14-messaging/delivery-log-and-tracking.md)              |
| Refunded in part at the gateway's own site    | The whole order turns `refunded`                                   | "Refunded"                    | Nobody. [Notices](../13-money/notices-from-outside.md), **Found** 3       |
| Our refund got no answer                      | Attempt `ERROR`, money unknown, order `paid`                       | Nothing                       | [Refunds](../11-order-desk/refunds.md) J2. **Do not press again**         |

## Decision points

- **Part by wallet** (`useWallet` at the checkout): the balance is held, the gateway gets the rest; the
  hold is freed when the order is cancelled, and stray ones every five minutes.
- **Deposit at the desk**, rest online: an attempt begun **before** the deposit resumes with the old sum.
- **A link from staff**: 72 hours, longer than the order's own 48, and of no use with a redirect gateway.

## What others see at the same moment

- **Other buyers**: taken from the hold, sold from the settlement. **Desk**: `pending_payment`, then `paid`
  at the next load. **Accountant**: the invoice from the commit, with the seller data of that moment.

## Hand-overs

Buyer → gateway → API (notice) → worker (mail); API → reviewing operator (only when something does not
match); reviewer → the gateway's own panel, since there is no refund in the panel for money without an order.

## Seen as a product

1. **Three clocks.** The hold's 48 hours run from the cart, the order's from the checkout, the link's 72
   from the desk. A buyer may be inside one and outside another, and only one of them shows.
2. **Every "kept and flagged" ends at a person who has no button for it**: no refund of money without an
   order, no "resolved" mark ([review](../13-money/payment-review.md) J3).
3. The buyer whose money bought nothing hears nothing. It should be a message of its own.
