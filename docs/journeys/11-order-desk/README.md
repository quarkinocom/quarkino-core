# Order desk

Where staff work with orders. Three jobs live here. **Writing an order for somebody** who is on the phone or at the counter: a draft, its pieces, its prices, its delivery, and the moment it becomes an order. **Working an order that exists**: moving it along its states, correcting it, taking money, giving money back, handing it over, closing it. And **running the rules**: the workflow that says which states there are and what each move does, and the list of pieces that are held for somebody.

An order placed at the shop's own checkout (12-buying) arrives here already placed. Nothing on this desk re-prices it.

## Who takes part

| Who                                                                                   | What they do here                                                                                                                                     |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Customer                                                                              | Never calls these routes. Gets the emails, opens the payment link, reads the order on their own pages (12-buying). Is never told that a draft exists. |
| Desk operator (`order_desk:manage`)                                                   | Drafts, holds, finalising, payment links. Also reads orders and stock.                                                                                |
| Desk author (`order_desk:author`)                                                     | Writes drafts; cannot finalise, mint a link or silence the customer's mail.                                                                           |
| Order worker (`orders:manage`)                                                        | Order list, status, edits of a placed order, refund, close, handover. `orders:author` is the same without refund, close and handover.                 |
| Holder of `order_discounts:manage`                                                    | Sets a price that differs from the catalogue, gives a discount, goes over the bound of a free line or of a hold. Not part of any ordinary role.       |
| Holder of `order_payments:manage`                                                     | Says "the money arrived". Not part of any ordinary role, because it is a claim nobody else checks.                                                    |
| Holders of `order_unpublished:manage`, `order_reopen:manage`, `coupon_release:manage` | Sell what is not published, reopen a closed order, give a used code back. Three separate powers.                                                      |
| Owner with `settings:manage`                                                          | The workflow, and the settings of the desk.                                                                                                           |
| The system                                                                            | Cancels unpaid orders, expires drafts, releases holds, warns of expiring holds, closes old orders. Every one of them acts through the same workflow.  |
| The gateway                                                                           | Takes the money back when a refund is pressed, and tells the instance of payments ([notices from outside](../13-money/notices-from-outside.md)).      |

A power with three segments, such as `orders.reopen.create` or `order_desk.payments.create`, is **not** covered by `orders.*` or `order_desk.*` [src/services/authz/legacy-aliases.ts]. The fulfilment role holds coupons, the desk, orders, payment review and shipping, and none of those powers.

## The map

```mermaid
flowchart TD
  H["Holds"] -->|"convert"| L["Draft lines and prices"]
  S["Starting a draft"] --> L
  L --> D["Delivery, codes and finalising"]
  D -->|"finalise"| P["Order waiting for payment"]
  SHOP["Shop checkout (12-buying)"] --> P
  P --> M["Taking the money"]
  P --> E["Editing a placed order"]
  M -->|"all of it arrived"| PAID["Paid order"]
  PAID --> W["Working an order"]
  PAID --> R["Refunds"]
  W -->|"delivered"| C["Closing and reopening"]
  R --> C
  WF["Order workflow"] -. "says which moves exist" .-> W
  WF -. "and what each one does" .-> R
```

## The states its records move through

| Record           | States                                                                                                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order, as seeded | `draft` → `pending_payment` → `paid` → `handed_to_courier` → `shipped` → `out_for_delivery` → `delivered`. Aside: `cancelled`, `refunded`. The owner may add, rename and remove states; `draft` and `refunded` are named in code [src/services/order/workflow/default-workflow.ts]. |
| Order's payment  | `PENDING`, `PARTIALLY_PAID`, `PAID`, `REFUNDED`. Not the same thing as the state: an order can be `cancelled` and `PARTIALLY_PAID`.                                                                                                                                                 |
| Order, closure   | open ↔ closed (`closedAt`). Orthogonal to the state; only a terminal state can be closed.                                                                                                                                                                                           |
| Draft            | Live until `expiresAt` (72 hours unless the setting says otherwise), then cancelled by the sweep. Finalising clears the expiry.                                                                                                                                                     |
| Draft version    | A number that moves with every change. The operator sends back the one they read.                                                                                                                                                                                                   |
| Draft line       | Available, or flagged `unavailableAt` when its piece was sold, deleted or retired. A flag blocks finalising.                                                                                                                                                                        |
| Hold             | `ACTIVE` → `RELEASED` or `CONSUMED`. "Expiring" in the list is not a state: it is an active hold whose time has passed and which the sweep has not reached.                                                                                                                         |
| Payment link     | `live`, `expired`, `revoked`, `amount_changed`. Worked out on reading, not stored.                                                                                                                                                                                                  |
| Refund attempt   | `PENDING` → `SUCCEEDED`, `FAILED` or `ERROR`; `ERROR` and a stale `PENDING` → `SUCCEEDED` or `FAILED` by an operator.                                                                                                                                                               |

## Rules that hold everywhere here

- **The switch.** `checkout` off closes `/admin/orders`, `/admin/reservations` and `/admin/order-workflow`. `/admin/refund-attempts` has no switch, so money in doubt can always be looked at [src/modules/commerce/module.ts]. The draft-expiry and unpaid-cancel sweeps wait while it is off; the release of a cart's expired holds does not. A hold under an order (a draft or an unpaid order) has no clock of its own and ends with the order.
- **Organisation.** A list shows the operator's own organisation. One record is found in the operator's reach; outside it the answer is 404, never 403, so nobody learns that it exists.
- **The session.** None or expired: 401. Without the permission: 403 `auth.you_do_not_have_permission_to`. A form that was filled in is not kept by the server; the page has to keep it across the sign-in.
- **Money** is whole minor units of the order's own currency, fixed when the order is written. No screen here changes the currency. Amounts are formatted by the client.
- **Language.** Error texts follow the operator's language; mail follows the order's own `locale`. Titles, references and reasons are shown as typed, so a Persian title sits inside an English table: the cell must set its own direction, and order numbers, codes and amounts stay left to right.
- **A lost network after the call.** Drafts answer a repeat with 409 `order_desk.version_stale`, which means "it may have worked: read again"; opening a draft, adding a line or a free line, an agreed price, extending and converting a hold, adding a line to a placed order, a refund and a status move take an optional `Idempotency-Key`, and a repeat with it answers the first answer. Payments are protected by a key. Everything else says so in its journey.
- **Silence after success.** Mail and other effects after a move run when the move is already written. If they fail the answer is still 200 and only the log knows [src/services/order/workflow/transition.service.ts].

## Neighbours

[12-buying](../12-buying/README.md) (cart, checkout, the customer's own order pages, the payer's side of a payment link), [13-money](../13-money/README.md) (payments, the review queue for receipts, wallets), [03-governance](../03-governance/README.md) (bulk order moves, approvals, audit), [09-catalogue](../09-catalogue/README.md) (products, variants, stock), [02-people](../02-people/README.md) (customers), [01-access](../01-access/README.md) (roles and capabilities), [04-instance](../04-instance/README.md) (switches and settings); [10-promotions-tax-shipping](../10-promotions-tax-shipping/README.md) (codes, tax, shipping methods and slots).

Reference: [order workflow](../../order-workflow.md) · [payments](../../payments.md) · [wallet](../../wallet.md) · [shipping](../../shipping.md) · [authorization](../../authorization.md) · [concurrency](../../concurrency-contract.md) · [lists](../../list-contract.md) · [screens](../../admin-panel/screens.md)

## Files

| File                                                                 | What it tells                                                                            | Operations |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| [order-workflow.md](order-workflow.md)                               | The owner shapes the states and moves                                                    | 5          |
| [working-an-order.md](working-an-order.md)                           | Find an order, read it, move it along, record who took it                                | 4          |
| [starting-a-draft.md](starting-a-draft.md)                           | Look up customer and piece, open a draft, come back to it, give it up                    | 7          |
| [draft-lines-and-prices.md](draft-lines-and-prices.md)               | Pieces, free lines, agreed prices, the lock, the discount                                | 7          |
| [draft-delivery-and-finalising.md](draft-delivery-and-finalising.md) | Address, courier, codes, where it came from, silence, and the moment it becomes an order | 7          |
| [editing-a-placed-order.md](editing-a-placed-order.md)               | Change lines or address after placing, give a code back                                  | 5          |
| [taking-the-money.md](taking-the-money.md)                           | Payment links and payments recorded by hand                                              | 4          |
| [refunds.md](refunds.md)                                             | Give the money back, and settle the attempts nobody knows the end of                     | 4          |
| [closing-and-reopening.md](closing-and-reopening.md)                 | Freeze a finished order; undo it with a reason                                           | 3          |
| [holds.md](holds.md)                                                 | Who is holding what, extend, release, turn into a draft                                  | 4          |
