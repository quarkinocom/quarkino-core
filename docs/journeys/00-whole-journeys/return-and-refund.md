# A return and a refund, from both sides

The buyer holds a thing they do not want; the shop holds their money. There are **four** doors through
which money goes back, they behave differently, and only one of them looks at the thing.

## Who, and what must be true first

- **Buyer** with an account and a delivered order. **Guests** have no door of their own.
- **Returns operator**: `claims` permissions, and the capability of the refund that "finalised" makes.
- **Desk operator** with the refund move, for an unsent order. Reasons exist
  ([return reasons](../12-buying/return-reasons.md)).

## The four doors

| Door                  | When                     | Money                           | Pieces            | Code's use | Paper              | Mail              | Told in                                     |
| --------------------- | ------------------------ | ------------------------------- | ----------------- | ---------- | ------------------ | ----------------- | ------------------------------------------- |
| Buyer cancels, unpaid | `pending_payment`        | None; wallet hold freed         | Freed             | Given back | None               | `order.cancelled` | [own orders](../12-buying/own-orders.md) J4 |
| Buyer cancels, paid   | `paid`, not handed over  | Whole, gateway and wallet       | Back on the shelf | Given back | **No** credit note | `order.cancelled` | [own orders](../12-buying/own-orders.md) J4 |
| Desk refunds          | `paid` only              | Whole, gateway and wallet       | **Not** put back  | **Kept**   | None               | **None**          | [refunds](../11-order-desk/refunds.md)      |
| A return is finalised | Within the reason's days | What was accepted, line by line | By the decision   | Kept       | Credit note        | `claim.finalised` | [return desk](../12-buying/return-desk.md)  |

## The walk in one picture

```mermaid
sequenceDiagram
  participant B as Buyer
  participant A as API
  participant R as Returns operator
  participant S as Shelf
  participant G as Gateway
  participant I as Inbox
  B->>A: "GET /me/returns/reasons"
  B->>A: "POST /me/orders/{id}/claims/evidence, then /claims"
  A->>I: claim.raised
  A->>R: claim.raised.ops
  B->>S: sends the parcel (outside)
  R->>A: "POST /admin/claims/{id}/transition received"
  A->>I: claim.received
  R->>A: "POST /admin/claims/{id}/inspect"
  R->>A: "POST /admin/claims/{id}/decide"
  R->>A: "transition finalised"
  A->>G: refund
  A->>S: stock movement
  A->>A: credit note, wallet part
  A->>I: claim.finalised
```

## The walk

1. **The buyer asks** ([asking for a return](../12-buying/asking-for-a-return.md) J1): the order, the line,
   how many, why, photographs. The deadline is worked out from the reason's days and frozen.
   `POST /me/orders/{id}/claims`. They get `claim.raised`; staff get `claim.raised.ops`. In some places the
   law gives a withdrawal without a reason: `POST /me/orders/{id}/withdraw` (J2).
2. **The label.** The system makes none. How to send it back is text in the reason or a telephone call.
3. **Waiting.** Every five minutes a sweep looks for claims that stand too long in one state and tells staff once per threshold (`claim.ageing`); the buyer sees
   "raised" in `GET /me/returns/{id}` and may take it back (`POST /me/returns/{id}/cancel`, nobody is told).
4. **The parcel comes**: "received" → `claim.received` ([return desk](../12-buying/return-desk.md) J2).
5. **Inspection**: what is in it, its condition, per line. Then **decision**: how many accepted, the
   resolution, the words.
6. **Finalised**, in this order: refund at the gateway, stock movement, credit note, the wallet's part,
   `claim.finalised` (J2, J3). Or **rejected**, with `claim.rejected` (J4).
7. **The bank** shows it days later. Nothing here tells the buyer how many.

### The other walk: it was never sent

1. The buyer presses cancel; a paid order is refunded and restocked in one move. Or they telephone.
2. The operator cannot cancel ([paid to delivered](paid-to-delivered.md)), so they refund:
   `POST /admin/orders/{id}/refund`. Then by hand: the piece back by
   [a movement](../09-catalogue/stock-movements.md), the code by
   `POST /admin/orders/{id}/coupons/{code}/release`, a mail of their own.
3. **No answer from the gateway**: the attempt is `ERROR`. They look at the gateway and settle it with
   `POST /admin/refund-attempts/{id}/resolve` ([refunds](../11-order-desk/refunds.md) J2). Pressing refund
   again in between makes the order look refunded with nothing sent.

## Decision points

- **Money back or a wallet credit?** A goodwill part is [a credit](../13-money/wallet-desk.md): it needs no
  return and no gateway, and it has its own audit row.
- **Paid by cash or transfer**: a return finalises, sends nothing, and the order says `refund_due` with the amount. Give it back and record it ([refunds](../11-order-desk/refunds.md) J3).
- **A membership or a file in the order**: refund and cancel end both. A return now does too, for the returned lines only: its finalising revokes the downloads those lines granted and ends the memberships only they bought; other lines keep theirs (F-195) [src/services/order/claim/default-process.ts:178-185].
- **The wallet's part**: the refund is split once in the order's proportion: the card gets its share, the wallet its own where `wallet_refundable` allows, and nothing moves across (F-097). The delivery fee comes back with the first claim that gives anything back, when the reason says `refundsShipping`.

## Where it breaks off, and how it is picked up

| Where                          | What is left                                                                                                                                 | How to go on                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The window has passed          | 409 `claim.not_eligible`, or the reason's refusal                                                                                            | The desk may raise it only if the reason's days are widened. Otherwise a credit |
| A guest asks                   | Nothing of their own                                                                                                                         | The desk raises it: [return desk](../12-buying/return-desk.md) J1               |
| The parcel never comes         | `raised` for ever                                                                                                                            | Reject it; the line is then **closed for good**, whatever comes later           |
| Part of the line was refused   | The line is closed for good                                                                                                                  | A credit, by hand                                                               |
| Two operators finalise at once | The refund is keyed by the claim: a paid one is answered from, one still at the gateway is 409 `refund_resolution.attempt_in_flight` (F-096) | Wait and read the claim                                                         |
| Card and store credit together | Split once in the order's proportion (F-097)                                                                                                 | —                                                                               |
| A damaged piece                | Written off a second time                                                                                                                    | A correcting movement                                                           |
| A good piece                   | In stock, still `sold`                                                                                                                       | Set it buyable by hand in [units](../09-catalogue/variants-and-units.md)        |

The last two are **Found** in [return desk](../12-buying/return-desk.md) and
[asking](../12-buying/asking-for-a-return.md), with their places in the code.

## What others see at the same moment

- **Waiters on the [waitlist](../09-catalogue/back-in-stock-waitlist.md)**: told when the piece is buyable
  again, which a desk refund never causes.
- **Accountant**: a credit note for a return; nothing for a cancellation or a desk refund.
- **Auditor**: `OrderRefund` for the desk's refund; for a return only `ClaimRaisedAtDesk`. Who decided and
  who finalised is in the claim, or nowhere.

## Hand-overs

Buyer → parcel service → returns operator (no number joins them but the claim's id in a note); operator →
gateway → bank; operator → accountant, through the credit note.

## Seen as a product

1. **One question, four answers.** "Does the piece come back, is the code free, is there a paper, is the
   buyer told" differs by door without a reason visible to anybody. A table in the panel would be the
   start; the same effects for the same meaning would be the end.
2. Money moves three ways without an audit row (claim, refund attempt's decision, buyer's own cancel).
3. A buyer can cancel what an operator cannot.
4. **Fixed (F-195):** finalising a return runs `effect.revoke_returned_lines`: the returned lines' download grants are revoked and the memberships only they bought end; other lines keep theirs (`src/services/order/claim/default-process.ts:180`). Raising still does not ask what kind of line it is.
