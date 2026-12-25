# Buying, returning and documents

Everything from the first piece in a basket to the last paper about it. A **cart** collects pieces and tells what they cost now. The **checkout** turns it into an **order**, with every figure frozen. Paying moves the order on. Then the buyer follows it, downloads what was sold as a file, reads the **invoice**, and, if something is wrong, raises a **claim** (a return), which operators inspect, decide and finalise. The folder also holds the **terms documents** a person accepts: not part of commerce in the code, but what "I agree" at the checkout points at; the order records the version of the document the setting `checkout_terms_document` names (F-522).

## Who takes part

| Who                                                              | What they do here                                                                                                                                                                                  |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visitor (guest)                                                  | Keeps a basket by a cookie, checks out only when `checkout_guest_enabled` is on (off by default), pays, looks an order up by number and email. Cannot cancel, return, download or read an invoice. |
| Signed-in customer                                               | All of the above on their own account, plus cancelling, withdrawing, returning, downloads, invoices, accepting documents.                                                                          |
| Bearer of a payment link                                         | Pays one order and learns its number and amount. Nothing else.                                                                                                                                     |
| Operator of the order desk                                       | Draft orders, refunds, dispatch: told in 11-order-desk. Here: reads invoices (`orders.list`, `orders.view`) and renders them again (`orders.edit`).                                                |
| Operator of returns                                              | `claims.list` to read, `claims.create` to open one for a customer, `claims.process` to inspect, decide and move, and the capability `claims:manage` on top for each move.                          |
| Operator with `claims.config` (carried by `settings:manage`)     | The reasons a return may be raised under. Not carried by `claims:manage` [src/services/authz/legacy-aliases.ts].                                                                                   |
| Operator with `terms_documents.*` (carried by `settings:manage`) | Writes, schedules and publishes documents.                                                                                                                                                         |
| The gateway                                                      | Confirms or ends a payment: [notices from outside](../13-money/notices-from-outside.md).                                                                                                           |
| The system                                                       | Releases expired holds, warns holders, cancels unpaid orders after 48 hours, renders invoice pages, sweeps old pages, reminds about ageing claims.                                                 |

## The map

```mermaid
flowchart TD
  SHOP["Catalogue (09)"] --> CART["Cart"]
  CODE["Codes in the cart"] --> CART
  CART -->|"optional hold"| CART
  CART --> CO["Checkout"]
  TERMS["Terms documents"] -.->|"only a ticked box is sent"| CO
  CO -->|"store credit covers all"| PAID["Order paid"]
  CO --> PEND["Order waiting for payment"]
  PEND --> PAY["Paying an order"]
  PAY --> PAID
  PEND -->|"48 hours, or the buyer"| CANC["Order cancelled"]
  PAID --> INV["Invoice"]
  PAID --> DL["Downloads"]
  PAID --> TRACK["Own orders: list, tracker, cancel"]
  TRACK -->|"before dispatch"| CANC
  TRACK -->|"after delivery"| CLAIM["Asking for a return"]
  CLAIM --> DESK["Return desk"]
  REASON["Return reasons"] --> CLAIM
  DESK -->|"finalised"| CN["Refund, restock, credit note"]
  CN --> INV
```

## The states its records move through

| Record                          | States                                                                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cart                            | No state. Made by the first touch, even a read. One per person and organisation; a guest's lasts as long as its cookie (30 days). Merged into the person's on the first signed-in touch.                                                                                                     |
| Hold on a piece                 | `ACTIVE` → `CONSUMED` (sold), `RELEASED`. A hold is the cart's, then moves to the order; under the order it has no end of its own and ends with the order: sale, cancellation or a draft's expiry (F-091) [src/repositories/cart/reservation.repository.ts].                                 |
| Order (the workflow as shipped) | `draft` (hidden from the buyer) → `pending_payment` → `paid` → `handed_to_courier` → `shipped` → `out_for_delivery` → `delivered`; `cancelled` from `pending_payment` or `paid`; `refunded`. States are data: an instance may add its own [src/services/order/workflow/default-workflow.ts]. |
| Order's payment                 | `PENDING`, `PARTIALLY_PAID` (a deposit was taken at the desk), `PAID`, `REFUNDED`. Not the same thing as the state.                                                                                                                                                                          |
| Claim                           | `raised` → `received` → `inspected` → `finalised` or `rejected`; `raised` → `rejected` or `cancelled`. Decisions may be made in `received` and `inspected`. There is no way back, and no `received` → `rejected`.                                                                            |
| Claim's item                    | `PENDING` → `ACCEPTED` (with a quantity) or `REJECTED` (with a reason). Once.                                                                                                                                                                                                                |
| Invoice or credit note          | Never changes. A page of it (a render, per language and calendar): `PENDING` → `RUNNING` → `READY` or `FAILED`; a failed one is put back by asking again.                                                                                                                                    |
| Download right                  | Alive → spent (uses gone), revoked, or closed when the purchase's window (`availableUntil`) ends. A link's time runs out, and asking for a link gives it a new time, never past the window (F-134).                                                                                          |
| Document version                | `draft` → `scheduled` → `effective`; only one effective version is current. No way back and no delete.                                                                                                                                                                                       |

## Rules that hold everywhere here

- **The client sends no money.** Prices, tax, delivery and discounts are computed on the server at each step. `expectedTotalMinor` is the one figure sent, so that a change is refused instead of charged.
- **Amounts are whole minor units** with a currency code. No answer carries a formatted price. Messages do, always with two decimals ([own-orders.md](own-orders.md), Seen as a product).
- **Not yours and not there are one answer**, 404, for orders, claims, documents of an order and downloads.
- **Unknown body fields are refused** (400), and answers drop what their schema does not declare [src/plugins/validation.plugin.ts].
- **Switches.** `cart` gates `/cart`. `checkout` gates `/checkout`, `/orders`, `/me/orders`, `/me/returns`, `/me/downloads`, `/admin/fiscal-documents`. `/admin/claims` and every documents route have no switch [src/modules/commerce/module.ts]. A switched-off address answers 404, as if it had never been installed [src/plugins/require-feature.ts]. Jobs about holds run regardless.
- **An expired sign-in does not refuse the cart.** `/cart` and `/checkout` take a bad or expired token as a guest [src/plugins/auth.plugin.ts:738]; the person sees an empty basket, not a sign-in page.
- **Writes have no `If-Match` and no `Idempotency-Key`** on the buyer's side, except where a file says so.

## Neighbours

[Catalogue](../09-catalogue/README.md) (what may be bought, stock, waitlist), 10-promotions-tax-shipping (where codes, taxes and delivery methods are made; see [the index](../README.md)), [11-order-desk](../11-order-desk/README.md) (the operator's order page, refunds, reservations), [money](../13-money/README.md) (methods, wallets, receipts, notices), [album downloads](../06-editorial/album-downloads.md) (the address a download link opens), [address book](../02-people/address-book.md), [tax profile](../02-people/tax-profile.md), [signing in](../01-access/signing-in.md) (documents asked of a new account).

## Files

| File                                             | What it tells                                                                                                     | Operations |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ---------- |
| [cart.md](cart.md)                               | Putting pieces in a basket, how many, taking them out, gift wrapping, holding them, saving for later, suggestions | 8          |
| [codes-in-the-cart.md](codes-in-the-cart.md)     | A discount code: entering, losing, removing                                                                       | 3          |
| [checkout.md](checkout.md)                       | From basket to order, and the ways to pay that are offered                                                        | 2          |
| [paying-an-order.md](paying-an-order.md)         | Card, gateway page, payment link, bank transfer with a receipt                                                    | 6          |
| [own-orders.md](own-orders.md)                   | List, page, tracker, guest lookup, cancelling                                                                     | 6          |
| [invoices.md](invoices.md)                       | The buyer's invoice and its file; the operator's list of all of them                                              | 7          |
| [downloads.md](downloads.md)                     | The library of bought files                                                                                       | 2          |
| [asking-for-a-return.md](asking-for-a-return.md) | The buyer's side of a return, and the one-press withdrawal                                                        | 7          |
| [return-desk.md](return-desk.md)                 | The operator's side: receive, inspect, decide, finalise                                                           | 6          |
| [return-reasons.md](return-reasons.md)           | The reasons and their rules                                                                                       | 4          |
| [terms-documents.md](terms-documents.md)         | Documents people accept: writing, scheduling, reading, accepting                                                  | 10         |
