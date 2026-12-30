---
id: POST /admin/orders/drafts
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk.test.ts
dependsOn: []
settings: [order_desk.draft_ttl_hours, order_number_format, order_number_prefix]
i18n: error messages only
notes: "🔴 AC3's second half — an abandoned draft leaves no gap in the shop's sequence — was asserted nowhere. The prefix was; the consequence was not. Added here, and the sabotage numbered the first real order 000003."
---

# POST /admin/orders/drafts — opening an order at the desk

- **Tier:** 3 · **Auth:** admin (`order_desk.create`)
- **Test:** `test/endpoint/admin/order-desk.test.ts`

## What is already proved, and is not proved again here

`test/integration/order-desk-drafts.test.ts` covers the two properties this endpoint exists for: a
draft is invisible on every customer-facing order surface (it sweeps six routes rather than
spot-checking one), and it holds each stock-bearing piece attributably. It also proves the
all-or-nothing open — a draft whose second piece is gone leaves no order and no holds — which is
this bundle's **acceptance criterion 2**.

Those are referenced, not repeated. Two tests of one rule disagree the day the rule changes.

## 🔴 AC3 was proved by its mechanism, not by its consequence

The criterion says a draft carries a `DRAFT-` number "**never one from the shop's own sequence — an
abandoned draft must not leave a permanent gap an accountant reads as a deleted order**". The
existing coverage asserts the prefix. Nothing asserts the gap.

They are not the same claim. The prefix is how it is done; the gap is what goes wrong if it is not.
And the gap is reachable by a change that keeps the prefix looking fine, because `nextOrderNumber`
numbers by **counting** the rows already carrying the shop's prefix.

(In the `sequence` format, that is: eight-digit numbers, the default since #364, have no gaps to leave.) S2 opens three drafts, abandons two, finalises one, and asserts the survivor is numbered `…000001`.
Removing the draft's provisional number so it draws from the shop sequence numbers it **`ORD-2026-000003`** —
two numbers belonging to orders that were never placed. That is the assertion an accountant would
make, and it is one line.

## The desk is not the order queue

S8 refuses an admin holding `orders:manage` — every ordinary order right and no desk right. The
route gate is `order_desk.create`, and `order_desk:manage` is deliberately not part of
`orders:manage`: a fulfilment operator who may move an order through its states has no business
inventing one at a price nobody published. Pointing the gate at `orders.create` turns S8 red, and
`POST /admin/orders/drafts/customers` with it, which is how the two are shown to share one gate.

| #   | Given / When                                            | Then                                                              | Class              |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------- | ------------------ |
| S1  | a customer and one published piece                      | 201; the row, its line and its hold all agree to the cent         | happy + round-trip |
| S2  | 🔴 two drafts abandoned, a third finalised              | the first real order is `…000001`, not `…000003`                  | round-trip         |
| S3  | no `lines` key                                          | 400 `REQUEST_VALIDATION`, `details.fields` naming `lines`         | validation         |
| S4  | `lines: []`                                             | 400 — an order of nothing is not a draft                          | validation         |
| S5  | `quantity: 0`                                           | 400                                                               | validation         |
| S6  | an undeclared `discountCents` on the body               | 400 rather than a silently ignored discount                       | validation         |
| S7  | a malformed email                                       | 400                                                               | validation         |
| S8  | a piece id that is not an entry                         | refused, and `order.count()` is unchanged                         | notfound           |
| P1  | 🔴 a customer with a confirmed phone and no email (#68) | 201; the draft has the phone, no email                            | happy + round-trip |
| P2  | 🔒 an unconfirmed phone; a typed word; a typed phone    | 400 `order_desk.email_required`; 422 naming `phone`; 201 in E.164 | validation         |
| S9  | no cookie; a garbage token; `orders:manage` only        | 401, 401, 403                                                     | unauth + forbidden |

**Not applicable:** `list`, `ownership` (the desk is not owner-scoped), `feature-gate`, `locale`,
`ratelimit` (the three lookups are rate-limited; this is not), `conflict` (a draft has no unique
business key — the duplicate case is the piece already held, which is AC2 and lives next door).

## A product sold by variant (M79 IDEA-79.4, #1350)

A product with variants has no unit of its own, so the desk is told which one, as the cart is: a
line takes `productUnitId`. The server never picks a size for an operator. Held in
`test/endpoint/admin/order-desk-variants.test.ts`, each case over two sizes of one shirt so that a
path still resolving the product to one unit cannot pass.

| #   | Given / When                                      | Then                                                                         | Class      |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| V1  | a product sold by variant, and no `productUnitId` | 422 naming `productUnitId` (`cart.variant_required`); no order, nothing held | validation |
| V2  | both sizes as two lines                           | 201; two lines, each its own unit, price and code; both held                 | happy      |
| V3  | another product's unit; a retired one             | 422 `order_desk.piece_not_sellable` on `productUnitId`; no order             | validation |
| V4  | a product without variants, as before             | 201; the line carries the product's own unit                                 | happy      |

## A product that is not published (F-084)

A line naming a product entry whose status is not `PUBLISHED` is refused as an unknown id is: 422
`order_desk.piece_not_sellable` on `productEntryId`, with no order, line or hold written (a mixed request is refused
whole), unless the operator holds `order_desk.unpublished.create`. Held in `test/endpoint/admin/order-desk.test.ts`.
