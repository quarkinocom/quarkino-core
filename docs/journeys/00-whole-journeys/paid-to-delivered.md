# An order from paid to delivered, at the desk

Three people and a van. The order knows five states; between two of them somebody has walked to a shelf.

## Who, and what must be true first

- **Desk operator**: `orders.list`, `orders.view` and the capability of each move. **Packer**: often the same
  account on a telephone. **Courier**: outside; nothing a carrier's system sends moves an order.
- An order in `paid`. The seeded [workflow](../11-order-desk/order-workflow.md), or the owner's own.

## The walk in one picture

```mermaid
sequenceDiagram
  participant D as Desk
  participant A as API
  participant W as Worker
  participant P as Packer
  participant C as Carrier
  participant I as Buyer's inbox
  W-->>D: order.paid.ops
  D->>A: "GET /admin/orders/ (paid)"
  D->>A: a remark, a label
  P->>A: "PATCH /admin/orders/{id}/status handed_to_courier, code, date"
  A->>W: after the commit
  W->>I: order.handed_to_courier
  C-->>P: "a telephone, or the carrier's own page"

  P->>A: "PATCH ... shipped"
  W->>I: order.shipped
  P->>A: "PATCH ... out_for_delivery"
  W->>I: order.out_for_delivery
  P->>A: "PATCH ... delivered"
  A->>A: cash-back
  W->>I: order.delivered
  Note over A: a day later, or whenever the sweep is set
  W->>A: closed by the system
```

## The walk

1. **The morning list.** `GET /admin/orders/` with a [saved view](../03-governance/saved-views.md) "paid, oldest
   first" ([working an order](../11-order-desk/working-an-order.md) J1). `order.paid.ops` came by mail for
   each, to the operations addresses and not to a person.
2. **Read one.** `GET /admin/orders/{id}`: lines, address, delivery and slot, provenance, events, what the
   buyer wrote. The page builds the buttons from the workflow, the state and the operator's own
   capabilities; the order does not name its moves.
3. **Say who does it.** There is no assignee on an order. [A label](../03-governance/labels.md) or
   [a remark](../03-governance/remarks.md) that mentions a colleague (`remark.mention`) is what there is.
4. **Change it before it goes**: address, a line, a code
   ([editing a placed order](../11-order-desk/editing-a-placed-order.md)); `GET /admin/orders/{id}/edit-policy`
   says what may still be changed. The buyer gets `order.edited`.
5. **Papers.** The invoice ([invoices](../12-buying/invoices.md) J2) is made on demand. No packing slip and no
   carrier label is made by the system (_unverified_ beyond the operations listed).
6. **Out of the door.** `PATCH /admin/orders/{id}/status` with the state, the tracking code, the expected day
   and a note (J2). 200; mail to the buyer. Or at the counter: `POST /admin/orders/{id}/handover`, which
   writes who received it and **does not move the state** (J3).
7. **On the road.** `shipped`, `out_for_delivery`. A carrier pointed at `POST /webhooks/carrier/{providerKey}` gets 202 and nothing happens ([notices](../13-money/notices-from-outside.md) J3): every state is typed by a person. The buyer reads
   `GET /me/orders/{id}/tracker` ([own orders](../12-buying/own-orders.md)).
8. **Delivered.** The last move; cash-back is credited to the buyer's wallet, where the plan or rule gives it.
   From here only [returns](return-and-refund.md).
9. **Closed.** By a person, or by the daily sweep after the set days
   ([closing and reopening](../11-order-desk/closing-and-reopening.md)). Closing stops edits, not moves.

## Decision points

- **Many at once**: `POST /admin/bulk/{resource}` with the order move ([bulk](../03-governance/bulk-actions.md)):
  each row by the same rules, each mail its own.
- **Skip a stage?** Not on the seeded graph: 409 with the allowed names. The owner may draw a shorter one.
- **The buyer wants to stop it.** Before `handed_to_courier` the **buyer** presses cancel on their own order;
  the operator cannot (below). After it, a return.
- **Silent sale**: an order finalised as silenced mails the buyer nothing, at no stage, for ever.

## Where it breaks off, and how it is picked up

| Where                                   | What is left                             | How to go on                                                                                                                      |
| --------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| No answer to a move                     | Moved or not                             | Read the order first; a second press is 409 and mails nothing                                                                     |
| A colleague was faster                  | 409 `order.state_moved`                  | Re-read                                                                                                                           |
| Wrong tracking code                     | It stands in the buyer's mail            | Send the next move with the right one, or null; no mail of correction. Tell them                                                  |
| The piece is not on the shelf           | A paid order without a piece             | [Refund](../11-order-desk/refunds.md) (only while `paid`), or a [movement](../09-catalogue/stock-movements.md) and an explanation |
| The operator wants to cancel            | 200 with a `reason`, from the order page | [Working an order](../11-order-desk/working-an-order.md); money received by hand is still to be given back                        |
| The parcel came back                    | `out_for_delivery` for good              | [Raise a return for the buyer](../12-buying/return-desk.md) J1; or `delivered` with a note                                        |
| The state was taken out of the workflow | 409 `order.state_retired`                | The owner puts it back                                                                                                            |
| The mail failed                         | The order has moved                      | [Delivery log](../14-messaging/delivery-log-and-tracking.md), then telephone                                                      |
| Delivered by mistake                    | Cash-back given, return window running   | No move back on the seeded graph; [wallet desk](../13-money/wallet-desk.md) for the cash-back                                     |

## What others see at the same moment

- **Buyer**: the state in their list and tracker at once, the mail after a moment, in the order's language.
- **Other operators**: the new state at their next load; no live topic for orders was found
  ([realtime](../04-instance/realtime.md), _unverified_).
- **Other systems**: `commerce.order.stateChanged` by [webhook](../14-messaging/webhooks.md), about five
  seconds later at best.
- **Auditor**: one `OrderStatusChange` per move, with the operator.

## Hand-overs

Payment → desk (a mail to an address, not to a person); desk → packer (a label); packer → courier (outside,
the code is the thread); courier → buyer (outside; the handover's name is kept for the shop only).

## Seen as a product

1. **No one owns an order.** Cases have an assignee, orders have not; with three packers two pack the same one.
2. **The operator cannot cancel.** checked in [11](../11-order-desk/working-an-order.md): the only moves ask a
   confirmation that the route cannot send. Every telephone cancellation becomes a refund without restocking.
3. Four states for one parcel, and one order is one parcel: a split delivery has no way to be said.
4. A carrier's address exists, verifies a signature and does nothing. Until it does, "delivered" is an operator's guess, and cash-back and the return window hang on it.
