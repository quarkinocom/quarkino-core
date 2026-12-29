---
id: POST /admin/orders/{id}/lines
auth: admin
feature: "—"
test: test/endpoint/admin/order-edit-admin.test.ts
dependsOn: ["GET /admin/orders/{id}/edit-policy"]
settings: []
i18n: error messages only
notes: "400 on a missing title and on an undeclared property, declared since #994 — a different status from the 422 the route DOES declare, for a different kind of caller mistake. 🔴 Cross-ORGANISATION access is not refused (#1052) — measured and pinned."
---

# POST /admin/orders/{id}/lines — adding a line to a placed order

- **Tier:** 1 · **Auth:** admin (`orders.edit`)
- **Test:** `test/endpoint/admin/order-edit-admin.test.ts`
- **Also covered by:** `test/integration/order-edit.test.ts` — the M39 T39.1j pass

## What is already tested, and is deliberately not tested again

This endpoint is the one the M39 pass exercises hardest, and it carries the bundle's money criteria
through it:

| Property                                                | Existing scenario                                                      |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| the totals follow, and nothing is collected             | `AC1 — an unpaid order may be edited, and the totals follow`           |
| an edit that raises the total records what is owed      | `AC2 — …records what is owed` — and `paymentTransaction.count() === 0` |
| lines are frozen once the goods are fulfilled           | `AC4 — a fulfilled order's lines are frozen, with a keyed reason`      |
| an invoiced order refuses a total-changing edit         | `AC5 — an invoiced order refuses a total-changing edit, explicitly`    |
| stock follows on a stock-committed order                | `AC7 — a line added to a stock-committed order is taken off the shelf` |
| the customer is told, unless suppressed                 | `AC6 — every edit notifies the customer…`                              |
| the audit carries the field diff and what it left owing | `AC6 — the audit row carries the field-level diff…`                    |

All of them go through `app.inject` on this route, so the caller is covered as well as the rule. None
is repeated here.

## The 400s it refuses with, declared since #994

A body with no `title`, and a body carrying an undeclared `discountCents`, are each refused
**400 `REQUEST_VALIDATION`**. The route declares 201, 401, 403, 404, 409 and **422**.

The 422 is the reason this one is worth stating rather than filing as a formality. This route already
declares a refusal status, so a client generated from the document has a branch for _the line was
rejected_ — and gets a 400 instead, for a different kind of mistake, with a different body shape. A
missing status is easier to notice when there is none; here there is one, and it is the wrong one.

The undeclared-property case matters beyond the status: a line is money, and a property the route
accepted and ignored would be a discount nobody applied and nobody can find.

## The refusals are asserted to have added nothing

Both scenarios count the order's lines afterwards. A 400, a 401 or a 404 that had already written a
line would be the same status, on an order somebody has already paid for.

## 🔴 An order belonging to another organisation — #1052

The admin order **list** is narrowed by `request.adminUser.organization.id`. Every by-id handler here
resolves through `loadEditableOrder` → `findOrderById(request.params.id)`, with no organisation
clause. Lane 5 measured the read, close and reopen family and called it a floor; this bundle measured
the rest of it, and the rest of it **writes**:

| request                                        | answer | and what it did to their data             |
| ---------------------------------------------- | ------ | ----------------------------------------- |
| `GET /admin/orders/{theirs}/edit-policy`       | 200    | —                                         |
| `PUT /admin/orders/{theirs}/address`           | 200    | their `shipTo` is replaced                |
| `POST /admin/orders/{theirs}/lines`            | 201    | 2 lines → 3, `totalCents` 100000 → 125000 |
| `DELETE /admin/orders/{theirs}/lines/{lineId}` | 200    | their line is gone                        |

The status is the smaller half of each row; every write scenario reads the foreign order back and
asserts the change landed. Not fixed here — `findOrderById` is a shared authorisation boundary and
#1052 is where it is being decided. Each assertion carries the value to expect once it is.

**The contrast is what makes it a missing boundary rather than an absent one.** The line removal
_does_ refuse a line belonging to another **order**, 404, and leaves it in place. One handler, one
lookup, two boundaries — and only the narrower of the two was ever written down.

| #   | Given / When                                 | Then                                            | Class             |
| --- | -------------------------------------------- | ----------------------------------------------- | ----------------- |
| S1  | 🔴 no `title`; an undeclared `discountCents` | **400** ×2 — declared since #994; no line added | validation        |
| S2  | an unknown order; no cookie; a garbage token | 404; 401; 401; no line added                    | notfound + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
`forbidden` and `conflict` — asserted on the `edit-policy` document and by the existing `AC4`/`AC5`.

## A product sold by variant (M79 IDEA-79.4, #1350)

🔴 The unit was asked for after the line and the money were written: a product sold by variant
answered 409 and the order kept the line and the new total. The unit is now chosen before anything
is written, and recorded on the line, so taking the line off returns that unit. Held in
`test/endpoint/admin/order-desk-variants.test.ts`.

| #   | Given / When                                         | Then                                                                         | Class      |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| V8  | 🔴 a product sold by variant, and no `productUnitId` | 422 naming `productUnitId`; the order's lines and total are what they were   | validation |
| V9  | size L named; then the line removed                  | 201, the line carries L and L is sold, M stands; removed, L is back in stock | round-trip |

## The piece comes with the line (#337)

The line, the money and the piece are one transaction. A piece somebody else holds or bought is **409**
`order_desk.piece_taken` with its `reference`, and the order keeps its lines and its total. An unpaid order
holds the piece until its payment sells it; a paid order buys it at once. Tested in
`test/integration/order-desk-piece-ownership.test.ts`.

## The price is the catalogue's, or takes the desk's pricing right (#348)

| #   | Given / When                                                     | Then                                                              | Class |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------- | ----- |
| Q1  | 🔒 `orders:manage` alone, a price above or below the catalogue's | 403 `order_desk.pricing_not_permitted`; no line                   | authz |
| Q2  | the same operator, the catalogue's price for this customer       | 201                                                               | happy |
| Q3  | `order_discounts:manage` as well, any price                      | 201; the audit row has `unitPriceCents` and `cataloguePriceCents` | happy |

## What is paid and owed moves with the total (#79)

Written in the edit's own transaction, under the order's lock. Tested in
`test/integration/order-edit-settlement.test.ts`.

| #   | Given / When                                                                            | Then                                                                                                                                     | Class      |
| --- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| M1  | 🔴 a paid order                                                                         | `PARTIALLY_PAID`, the difference owed, the state and `paidAt` as they were; the balance recorded makes it `PAID` with no second settling | round-trip |
| M2  | 🔴 one paid by card, on the ledger or before it was kept                                | only the difference is owed                                                                                                              | happy      |
| M3  | 🔴 one with a refund made as a favour                                                   | the refund is not asked back                                                                                                             | happy      |
| M4  | 🔴 then cancelled                                                                       | the card gets back all it was charged and no more; `REFUNDED`                                                                            | conflict   |
| M5  | 🔴 a payment of the old balance at the same moment, or a card charged for the old total | settled, and `PARTIALLY_PAID` for the rest                                                                                               | conflict   |
