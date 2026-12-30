# A purchase paid online, with every way it fails

The buyer presses "Pay", the money moves in another company, and somewhere between the two the order
becomes paid. One rule carries the design: **the gateway's word decides, the browser only looks**. The
failures are listed whole, because each of them is somebody's telephone call.

## Who, and what must be true first

- **Buyer**: the order's owner; the guest whose cookie made it; anybody signed in whose **proved** email is the
  order's (F-089);
  or the holder of a [payment link](../11-order-desk/taking-the-money.md).
- **Order** waiting for payment, within its 48 hours, something still due. Switch `payments`; a default
  provider that takes the order's currency. `POST /checkout/{orderId}/pay` takes **no method**: a buyer
  cannot choose between two online ones.
- **Gateway**: the card gateway knows our notice address and shares its secret. A **redirecting bank** (a
  gateway of the kit, [bank gateways](../13-money/bank-gateways.md)) sends no notice from server to
  server: the browser's return is its only report. **Worker**: running, or nobody is mailed.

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
  alt card gateway, or a gateway that sends notices
    B->>G: card, the bank's question
    G->>A: "notice: POST /webhooks/stripe or /webhooks/payment/{providerKey}"
    A->>A: "settle_payment, in one transaction"
    A-->>G: 200
    B->>A: "back: GET /payments/return/{providerKey} or /checkout/return/{providerKey}"
  else a redirecting bank, no notice
    opt the bank takes only a posted form
      B->>A: "GET /payments/redirect/{providerKey}?ref=..."
      A-->>B: a page that posts the browser to the bank
    end
    B->>G: pays on the bank's page
    G-->>B: sends the browser back, a link or a posted form
    B->>A: "GET or POST /payments/return/{providerKey}"
    A->>G: verify, with our amount
    A->>A: "settle_payment, in one transaction"
    A-->>B: "303 to /payments/result"
  end
  A->>W: after the commit
  W->>I: order.confirmation
  W->>D: order.paid.ops
  B->>A: "GET /me/orders/{id}, until it says paid"
```

## The walk

1. **Press.** `POST /checkout/{orderId}/pay`, with `{storeCard: true}` when a membership should renew
   from this card. 200 with a client secret (form in the page) or a redirect address
   ([paying an order](../12-buying/paying-an-order.md) J1). A second press at a card gateway resumes the
   same attempt, only for what is owed now; otherwise that attempt is closed `CANCELLED` and a new one starts
   for the balance (F-106). At a redirect gateway it starts another. For a bank that takes only a posted form,
   the redirect address is the instance's own `GET /payments/redirect/{providerKey}?ref=…`, which posts the
   browser on ([bank gateways](../13-money/bank-gateways.md) J1).
2. **The bank.** The order says "waiting for payment" to everybody. There is no state "at the bank".
3. **The notice** ([notices from outside](../13-money/notices-from-outside.md) J1, J2): signature over the
   raw body, the event's id written before anything else, amount and currency compared with the attempt. A
   redirecting bank sends none: step 6 is then the only report.
4. **Settlement** ([order workflow](../11-order-desk/order-workflow.md)), one transaction, in this order
   [src/services/order/workflow/default-workflow.ts:183-216]: the wallet's hold taken, the order marked
   paid, the pieces sold, the code's use counted and confirmed, the invoice issued, a membership begun.
5. **After the commit**: the confirmation to the buyer in the order's language, `order.paid.ops` to staff,
   download rights, the kept card, `commerce.order.stateChanged` to [webhooks](../14-messaging/webhooks.md).
   A failure here is logged and nothing is undone.
6. **The return.** `GET /payments/return/{providerKey}`, or `POST /payments/return/{providerKey}` for a bank
   that posts the payer back with a form, asks the gateway itself (with our amount), settles, and sends the
   browser on (303, to the client's `returnUrl` or else the storefront's `/payments/result`, with
   `payment=<the attempt's id>` and `status=paid|failed|cancelled|pending` set on it). `GET /checkout/return/{providerKey}`
   answers **bare JSON** to a person. Which of them the gateway was given is configuration; a kit gateway's
   default callback is `/payments/return/{providerKey}`.
7. **The page reads the order** until it is paid. That read is the truth.
8. The basket is still there. Nothing empties it; a read drops the pieces that are sold now
   ([cart](../12-buying/cart.md), [checkout](../12-buying/checkout.md)).

## Every way it fails

### Before the money moves

| What happens                                                                                               | Answer                                                                                                           | What the buyer sees           | How it goes on                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Paid, cancelled, or nothing due                                                                            | 409 `checkout.order_not_payable`                                                                                 | One sentence for three truths | Read the order                                                                                                                           |
| The guest's cookie is gone                                                                                 | 404 `order.not_found`                                                                                            | "No such order"               | Sign in with the same email; a link from the shop                                                                                        |
| Currency not taken                                                                                         | 409 `payment_gateway.currency_not_supported`                                                                     | Cannot pay                    | [Transfer](paid-by-transfer.md), if offered; else dead end                                                                               |
| Provider not set up                                                                                        | 503 `payment.provider_unknown`                                                                                   | Cannot pay                    | Developer                                                                                                                                |
| Declined                                                                                                   | Notice; the attempt stays open                                                                                   | Another card                  | Same form                                                                                                                                |
| Cancelled at the gateway, or the tab closed                                                                | `cancelled`, or nothing                                                                                          | Unpaid order                  | "Pay now" from the order; [a reminder](../14-messaging/reminders.md), if the owner switched it on                                        |
| Pressed more than 20 times a minute                                                                        | 429                                                                                                              | Wait                          | —                                                                                                                                        |
| The address had 10 failed returns in an hour                                                               | 429 (`commerce.payment_attempt`, F-260)                                                                          | Wait                          | The return itself is never refused                                                                                                       |
| A redirecting bank refuses the start, or the amount does not fit its range                                 | 400 `payment_gateway.gateway_refused` or `payment_gateway.amount_out_of_range`                                   | Cannot pay now                | The attempt is closed `FAILED`; the order is as it was: press again                                                                      |
| A redirecting bank does not answer the start in 10 s                                                       | 502 `payment_gateway.gateway_unavailable`                                                                        | Try again                     | Press again                                                                                                                              |
| A return with no receipt: the payer left the bank's page, or somebody typed the address with the reference | Most of the kit's gateways settle `CANCELLED` or `FAILED` from the posted fields without asking the gateway; 303 | "Cancelled" or "Failed"       | "Pay now" again; a later confirmed return still reopens the attempt ([bank gateways](../13-money/bank-gateways.md), Seen as a product 1) |

### After the money moved

| What happens                                                                               | What is true                                                                                                        | What the buyer sees                          | Who picks it up                                                                                                                                        |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser died                                                                               | Paid by the notice                                                                                                  | A mail                                       | Nobody needs to                                                                                                                                        |
| Notice late                                                                                | Waiting                                                                                                             | "Waiting"                                    | The return by `/payments/return` settles; `/checkout/return` only reports                                                                              |
| Notice twice                                                                               | Paid once                                                                                                           | —                                            | —                                                                                                                                                      |
| Signing secret missing, or wrong                                                           | All card payments wait (503, 400 to the gateway)                                                                    | "Waiting"                                    | Developer; the gateway repeats                                                                                                                         |
| The process died while handling                                                            | The claim stays unfinished; a repeat after ten minutes retakes it (F-162)                                           | A delay, then paid                           | The gateway repeats                                                                                                                                    |
| Another amount or currency, by a notice                                                    | Not paid; `payments.amount_mismatch` to staff                                                                       | "Waiting"                                    | [Review](../13-money/payment-review.md) J3                                                                                                             |
| A redirecting bank verifies another amount                                                 | `FAILED`, **no flag**; reversed where the gateway can, else a log line "reverse it by hand"; 303 `status=failed`    | "Failed" though money moved                  | Support, from the log; [bank gateways](../13-money/bank-gateways.md), Seen as a product 2                                                              |
| A redirecting bank's verify times out (10 s), answers no JSON, or a code that is not final | 303 `status=pending`; the attempt stays `PENDING`, nothing written                                                  | "Being checked"                              | A refresh posts again and asks again; otherwise the re-check asks every 3 min until its window ends ([bank gateways](../13-money/bank-gateways.md) J3) |
| The return never comes (tab closed at the bank)                                            | `PENDING`; the re-check asks the bank every 3 min, then `CONFIRMED`, or `FAILED` after 30 min (Asan Pardakht: 24 h) | "Waiting", then paid or failed with a reason | Pay again; where the bank never answered an operator is told, and support compares the bank's statement by hand                                        |
| The bank's receipt already paid another attempt                                            | Nothing settled; `payments.charge_reused`; 303 `status=failed`                                                      | "Failed"                                     | Review J3                                                                                                                                              |
| Two tabs of a redirect gateway, both paid                                                  | Paid once; the second kept and flagged                                                                              | Two charges                                  | Review J3; refund at the gateway                                                                                                                       |
| The order was cancelled meanwhile                                                          | Confirmed, flagged `payments.not_applied`; `payments.needs_review`                                                  | A cancelled order, money gone                | Review J3. **The buyer is told by nobody**                                                                                                             |
| The hold ended, the piece was sold to another                                              | Paid without a piece; nothing flagged                                                                               | "Thank you"                                  | Nobody. [Paying an order](../12-buying/paying-an-order.md), **Found** 1                                                                                |
| The invoice could not be made                                                              | Paid, no invoice                                                                                                    | No invoice                                   | The first read of it ([invoices](../12-buying/invoices.md))                                                                                            |
| Download rights failed                                                                     | Paid, no file                                                                                                       | No file                                      | No retry (_unverified_ in [downloads](../12-buying/downloads.md))                                                                                      |
| A holder bought the same membership again                                                  | Paid; the term is extended from its end (F-153)                                                                     | A new period                                 | —                                                                                                                                                      |
| The mail failed                                                                            | Paid                                                                                                                | Nothing                                      | [Delivery log](../14-messaging/delivery-log-and-tracking.md)                                                                                           |
| Refunded in part at the card gateway's own site                                            | The part is recorded; the order turns `refunded` only when the card's part is back in full (F-103)                  | The part refunded                            | —                                                                                                                                                      |
| Our refund got no answer                                                                   | Attempt `ERROR`, money unknown, order `paid`                                                                        | Nothing                                      | [Refunds](../11-order-desk/refunds.md) J2. **Do not press again**                                                                                      |

## Decision points

- **Part by wallet** (`useWallet` at the checkout): the balance is held, the gateway gets the rest; the
  hold is freed when the order is cancelled, and stray ones every five minutes.
- **Deposit at the desk**, rest online: an attempt begun **before** the deposit is closed and a new one starts
  for the balance (F-106).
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
4. A redirecting bank's mismatch reaches nobody but the log: no flag and no message. A timed-out verify
   is asked again by the re-check (#174) and confirmed, or failed at the window's end; an operator is
   told only when the bank never answered.
