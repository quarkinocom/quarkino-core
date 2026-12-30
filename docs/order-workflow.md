# The order workflow

_(M29 T29.13 — the order lifecycle as data.)_

An order's states and the moves between them are **rows**, not an enum. A shop
that needs `awaiting_pickup` adds it in the back office and wires it in; nothing
is deployed. What a move DOES is still code — a closed registry the workflow may
point at but can never extend — which is the line that makes an editable
lifecycle safe.

## The seeded graph

This is the default an instance starts with. It is a deliberate parity artifact:
the eight states below are the eight values of the `OrderStatus` enum it replaced,
and each transition runs exactly what the hand-written order services used to run.
The ninth, `draft`, is the second way into the graph and is described after the
table.

```mermaid
stateDiagram-v2
    [*] --> pending_payment
    [*] --> draft: an operator builds an order

    draft --> pending_payment: finalise_draft
    draft --> cancelled: abandon_draft

    pending_payment --> paid: settle_payment
    pending_payment --> cancelled: cancel_unpaid

    paid --> handed_to_courier: hand_to_courier
    paid --> cancelled: cancel_paid
    paid --> refunded: refund

    handed_to_courier --> shipped: ship
    shipped --> out_for_delivery: out_for_delivery
    out_for_delivery --> delivered: deliver

    delivered --> [*]
    cancelled --> [*]
    refunded --> [*]
```

| state               | category   | paid | fulfilled | notes                                     |
| ------------------- | ---------- | ---- | --------- | ----------------------------------------- |
| `pending_payment`   | PENDING    |      |           | the entry point; pieces are held          |
| `paid`              | PROCESSING | ✓    |           | pieces are sold; still cancellable        |
| `handed_to_courier` | PROCESSING | ✓    | ✓         | from here a customer can no longer cancel |
| `shipped`           | PROCESSING | ✓    | ✓         |                                           |
| `out_for_delivery`  | PROCESSING | ✓    | ✓         |                                           |
| `delivered`         | COMPLETED  | ✓    | ✓         | terminal; starts the 14-day withdrawal    |
| `cancelled`         | CANCELLED  |      |           | terminal                                  |
| `refunded`          | REFUNDED   |      |           | terminal                                  |

### The draft state (M39 T39.1b)

`draft` is where an operator **builds** an order on a customer's behalf, in the
order desk. It is a state in the graph and not a second machine beside it: it is
flagged `isEntry`, which makes it a second way **into** the graph rather than a
second beginning (`pending_payment` stays the one initial state). Its category is
`PENDING`, it is invisible to the customer (`customerVisible: false`), and it
holds no committed stock: its pieces are **reserved**, not sold, with an expiry.

| transition       | from → to                   | who may run it                                                      | what it does                                                                                                                                   |
| ---------------- | --------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `finalise_draft` | `draft` → `pending_payment` | an operator with `order_desk:manage`; never the customer or system  | no effects of its own: the desk service composes the order, numbers it and books the slot in one transaction first. Not offered as a "move"    |
| `abandon_draft`  | `draft` → `cancelled`       | an operator with `order_desk:manage`, and the system (expiry sweep) | releases the reservations and records the cancellation (`effect.release_reservations`, `effect.record_cancellation`); the customer is not told |

Both are reached from the order desk routes, `POST /admin/orders/drafts/{id}/finalise`
(the desk's `process` permission) and `POST /admin/orders/drafts/{id}/abandon` (its
`edit` permission), and not as a status move: the order detail's `availableMoves`
leaves `finalise_draft` out, because finalising a draft is its own act with its own
composition. A draft whose expiry has passed is abandoned by the scheduled sweep
(`expireStaleDrafts`) through the same `abandon_draft` edge, so the release is the
effect a cancelled checkout runs and not a second implementation of it. A draft's
coupon codes are not claimed until finalisation, so `abandon_draft` has no coupon
effect to run.

**Nothing reads a state KEY to make a decision.** Reports group by `category`;
"can this still be cancelled?" reads the `fulfilled` flag; "is this payable?"
reads `category === PENDING`. That is what lets a new state work everywhere at
once.

## What a transition may do

Four phases, in this order. Each exists because the alternative is a real
failure mode:

| phase      | runs                                | on failure                                       |
| ---------- | ----------------------------------- | ------------------------------------------------ |
| `guard.*`  | before anything; read-only          | 422 with the guard's reason; nothing was written |
| `pre.*`    | before the transaction              | the move is abandoned; nothing was written       |
| `effect.*` | INSIDE the state-change transaction | the whole move rolls back                        |
| `post.*`   | after the commit                    | logged and retried; the move **stands**          |

`pre` exists for exactly one thing: a call to the outside world that cannot be
rolled back. The Stripe refund on a cancellation is `pre` so that a refund
failure never leaves a piece back in stock while the customer is still charged —
the ordering the hand-written cancel service chose, now stated rather than
implied.

`post` is the mirror image: an email queue being down must never un-ship an
order.

## The effect registry

Effects are registered in code (`defineOrderEffect`) and referenced by key from
the data. A key may carry an argument after a colon —
`post.notify:order.shipped` — so one notification handler serves every event.

The admin API returns the whole registry, and the write path rejects a key that
does not exist **or is used in the wrong phase**. A typo can therefore never
become a transition that fails half-way through.

### Digital delivery (M29 T29.15)

| Key                           | Phase    | What it does                                                                 |
| ----------------------------- | -------- | ---------------------------------------------------------------------------- |
| `post.grant_downloads`        | `post`   | Issues one download grant per file on every DIGITAL line                     |
| `effect.revoke_downloads`     | `effect` | Kills the order's outstanding grants when the sale is undone                 |
| `effect.release_slot_booking` | `effect` | Frees the order's delivery-slot seat on cancel/refund (T29.22)               |
| `effect.create_shipment`      | `effect` | Ships the physical lines via the carrier; idempotent per transition (T29.23) |
| `post.fetch_tracking`         | `post`   | Pulls fresh tracking from the carriers; a failure never rolls back (T29.23)  |

The phases are chosen, not incidental. Granting is a **post** effect because
minting a grant emails a token and an email cannot be rolled back — running it
after the commit means the worst case is a grant for an order that definitely
reached a paid state, never the reverse. It is safe to re-run: the unique index
on `(order_line_id, field_key, item_index)` means a retried Stripe webhook
issues nothing new.

Revoking is an **in-transaction** effect for the opposite reason. If the state
change rolls back, the buyer is still paying for the order and must keep the
file; the revocation has to fall with it.

The seeded graph wires `post.grant_downloads` to `pay` and
`effect.revoke_downloads` to `cancel_paid` and `refund`. An owner may point them
at their own states instead, with no deploy.

## Editing it

`GET /admin/order-workflow` needs `orders:manage` (an order screen cannot render
a state list without it). Every write needs `settings:manage` — rewiring the
lifecycle is configuration, not fulfillment.

Each write validates the graph it would **produce**, not the field that changed:

- every state must be reachable from the initial one;
- exactly one state is the entry point;
- one rule per `(from, to)` pair.

A brand-new state has no edges yet, so it is reported as unreachable in
`problems` rather than refused — otherwise a new state could never be created at
all. The moment an edge is written, the rule is enforced properly.

Retiring a state is refused while orders sit in it. Should one end up in a
retired state anyway, it is **not stranded**: it keeps its key, reads fine, and
simply has no moves left until an owner restores the state.

## When the invoice is issued

As shipped, the settling move issues the invoice (`effect.issue_invoice` on `settle_payment`). An invoiced order refuses
every change of its amount, a line added or removed or a code released: 409 `order_desk.edit_invoiced`. So **a shop that
edits paid orders has to issue the invoice at dispatch**:

1. Add `effect.issue_invoice` to `hand_to_courier`, by `PUT /admin/order-workflow/transitions` with the whole move.
2. Then take it off `settle_payment`, the same way. In this order no order falls between the two; one invoiced already
   is not invoiced again.

A paid order can then be edited until it is handed over, its balance is paid by a link, by the customer or at the desk,
and the invoice is issued once, for the final total and with every line. Handing over does not wait for a balance: one
still owing is invoiced for its whole total. Held in `test/integration/order-invoice-at-dispatch.test.ts`.

- **An order never handed over gets no invoice.** From `paid` the shipped graph leads only to `handed_to_courier`,
  `cancelled` and `refunded`, so an order collected in the shop, or of files only, stays `paid` and is never invoiced.
  Give it a move of its own, for example `collect` from `paid` to a finished state `collected`, carrying
  `effect.issue_invoice` and `effect.credit_cashback`, and press it for each; or press `hand_to_courier`.
- **An order finished without its invoice says so**: the event `invoice_not_issued` on the order and the message
  `order.invoice_not_issued.ops`, once, when it enters a finished state of the category `COMPLETED`. One left in `paid`
  has not finished, and nothing is said of it: look at the list of paid orders.
- **The invoice is dated and numbered when it is issued**, in that year's series. The payment's date is said apart, as
  `effectiveAt` ("supplied" on the page, printed where the two days differ), and the reports count by it. An invoice states
  its date of issue, and the date of the supply or of the payment on account where that differs
  ([Directive 2006/112/EC, Article 226](https://www.legislation.gov.uk/eudr/2006/112/article/226)); Stripe likewise dates
  one from when it is finalised ([`effective_at`](https://docs.stripe.com/api/invoices/object)). Issued by the settling
  move, both are the instant of the payment, as before.
- **Until then the customer has no invoice**: `GET /me/orders/{id}/invoice` is 409 `order.invoice_not_issued_yet`, and
  takes no number.

## Timed moves

A transition with `autoAfterMinutes` fires from the sweep worker once an order
has waited that long in its `from` state — the classic use being auto-cancelling
an unpaid order so its pieces go back on sale.

Idempotence is structural, not bookkeeping: the sweep only selects orders **still
in the `from` state**, and the first move takes them out of it. A second run, or
a second worker, finds nothing.
