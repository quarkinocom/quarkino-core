---
id: GET /admin/orders/
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: []
settings: []
i18n: error messages only
notes: "The list contract — sort allow-list, date ranges, paging — is already covered in depth by `test/integration/admin-orders.test.ts`, including the page-2-continues-page-1 property. Referenced, not repeated."
---

# GET /admin/orders/ — the queue

**The customer filter (F-517).** `?ownerId=` is the customer an order belongs to, and asking for one customer's orders ("everything this customer bought") needs only the right to list orders: it narrows what the operator may already see. `?createdBy=` is the operator who keyed the order in, and naming anybody but yourself there still needs `supervision.list`. A draft records its author when it is opened (F-515), so `?status=draft&createdBy=<me>` is "my open drafts"; each row carries `expiresAt`.

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Tier:** 3 · **Auth:** admin (`orders.list`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## Most of this endpoint is already proved

`test/integration/admin-orders.test.ts` carries seven scenarios on the list alone: sorting by a
declared field with **page 2 continuing page 1**, reversing on the signed alias, the default order,
refusing a sort outside the allow-list _and never leaking the column name_, bounding by a date range
with the total matching the filtered rows, refusing an unparseable date rather than ignoring it, and
filtering by status with paging.

That is a stronger list suite than most bundles write, and the page-continuation property in
particular is the one that catches an unstable sort. None of it is repeated here.

What the scenarios below add is the endpoint's shape at the route: the guard trio, and what a list row
does and does not carry.

## What a row must not carry

An order holds a customer's email and a shipping address. The list is an admin surface so it may show
them, but it must not carry anything the detail endpoint deliberately withholds, and it must not carry
internal annotations. S3 asserts the negative with the shared kit rather than field by field.

| #   | Given / When                                          | Then                                                           | Class              |
| --- | ----------------------------------------------------- | -------------------------------------------------------------- | ------------------ |
| S1  | three orders in different states                      | 200; all three listed with `total`, `page`, `pageSize`         | happy + list       |
| S2  | no orders                                             | 200; `orders: []`, `total: 0` — an empty queue is not an error | list               |
| S3  | 🔴 any list read                                      | no internal annotations in the body                            | pii                |
| S4  | `sort=` outside the allow-list                        | 400 naming `sort`, and the message does not name the column    | validation         |
| S5  | no cookie; an admin without `orders.list`; a customer | 401, 403, 403                                                  | unauth + forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `notfound`, `ownership` (instance-wide),
`feature-gate`, `locale`, `ratelimit` (covered by `_meta/rate-limit-policy.test.ts`).
