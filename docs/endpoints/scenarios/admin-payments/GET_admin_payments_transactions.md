---
id: GET /admin/payments/transactions
auth: admin
feature: "—"
test: test/endpoint/admin/payments.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The ledger. Covered in depth next door — filters, the date-only range and its boundary, the declared sorts. What is added here is the credential walk."
---

# GET /admin/payments/transactions — scenarios

- **Auth:** admin · **Permission:** `payments:review`, or a payable kind's own read permission (an
  order's is `orders.list`)
- **Test:** `test/endpoint/admin/payments.test.ts`

## Already covered, thoroughly

`payments-transactions-admin.test.ts` holds the grid: newest-first listing with a tracking code,
filters by status, provider, amount range and tracking code, pagination, a date-only range covering
the whole day it names and excluding the boundary, an unparseable date refused rather than silently
returning the whole table, sorting by amount, a sort that is not declared refused, and the 403 for an
EDITOR.

None of that is repeated. The one thing this file adds is the credential walk, because AC1 names the
list surfaces and a transaction row carries a provider key that a careless join could widen into the
method's credentials.

## One order's payments (#131)

`orderId` lists the payments of one order (the kind `order` with that id), and `relatedId`, with `kind`,
those of any payable, so an order's page can show its own ledger. An id nothing paid for lists nothing.
Both ride the existing index on `(relatedType, relatedId)`, and neither widens what the caller may see:
the kinds hidden from a holder of `payments:review` alone are still left out. The test is the ledger
group of `test/endpoint/admin/payments.test.ts`.

## Scenarios

| #   | Class  | Scenario                              | Expect                                      |
| --- | ------ | ------------------------------------- | ------------------------------------------- |
| 1   | 200 🔴 | list with a configured method present | no credential blob and no `credentials` key |
| 2   | 401    | no cookie                             | 401                                         |

## Two desks at one queue (M81 T81.8)

The ledger holds payments for whatever a module declared payable, not only orders. It is read by a
holder of `payments:review`, or of a kind's own read permission. An operator who holds only
`payments:review` is not shown the payments of a kind with a desk of its own (the shop's orders);
one who holds `orders.list` reads all of it, as before. `kind` and `opsFlag` filter; a row carries
`methodKey` and `opsFlag`.

| #   | Class  | Scenario                                                       | Expect                         | Test                                         |
| --- | ------ | -------------------------------------------------------------- | ------------------------------ | -------------------------------------------- |
| 3   | 200    | a holder of `payments:review`, filtering by kind and by status | the matching rows              | `test/endpoint/payments/queue.test.ts`       |
| 4   | 200 🔴 | AC16: `payments:review` alone, in an instance with a shop      | no order's payment in the list | `test/endpoint/admin/payment-review.test.ts` |
| 5   | 403    | an operator who holds neither right                            | 403                            | both                                         |

## Whose it is (#222)

An operator of one organisation of several is listed that organisation's payments, with `total` and `counts` of
those; a wallet's top-up has no organisation and is the instance's. Another organisation's order named in
`orderId` lists nothing, as an order that never was does. `organizationId` on a row says whose it is.
`orders.list@all_orgs` lists the payments of every order. Test: `test/integration/payment-organization.test.ts`.
