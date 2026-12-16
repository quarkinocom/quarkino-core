---
id: GET /admin/orders/{id}/reopens
auth: admin
feature: "—"
test: test/endpoint/orders/order-close.test.ts
dependsOn:
  - POST /admin/orders/{id}/reopen
settings: []
i18n: n/a
notes: "Narrowed through the order's organisation (#1052), and the declared sort, date bounds and id set are applied (#1127). An unknown order id is a 200 with an empty page."
---

# GET /admin/orders/{id}/reopens — scenarios

- **Auth:** admin · **Permission:** `orders.view`
- **Test:** `test/endpoint/orders/order-close.test.ts`

## Oldest first, and that is a decision rather than a default

Every other admin list here defaults to newest first because it is a queue of things to deal with. This
one is a **narrative**: a period reopened three times is read forwards. Already asserted by
`returns the history paginated, with the operator resolved beside their id`, together with the page
metadata and the actor resolved **beside** the id rather than instead of it (#545).

## It served other organisations' histories (#1052) — fixed

`listOrderReopens` is `where: { orderId }`, and the id comes straight from the URL. So a reopen row
belonging to another organisation is served in full — the reason somebody typed, when their period was
closed, and the actor resolved to a **display name**. S1 records it.

This is also where the fail-closed registry that covers this model reports green.
`organization-scope-parent-reads.test.ts` has `OrderReopen` in its corpus — it is declared
`scoped("Order")` — and passes this read under **form 2a**, "addressed through the parent's foreign
key", because the query says `where: { orderId }`. The rule is working exactly as specified, and this is
where it is weakest: **addressing a row by its parent's foreign key proves nothing about whether the
parent was authorised.**

## An order that does not exist is a 200 with an empty page

Not a 404. The handler never resolves the order at all, so "no rows for this id" and "no such order" are
the same answer. S3 pins it as the behaviour it is rather than asserting the 404 it is not: on this
endpoint the 200 is arguably right — a history is a set, and an empty set is a legitimate answer — and
it is the same shape #866 records for `GET /admin/entries/{id}/references/incoming`, _"the most
reassuring answer to the most dangerous question"_. Recorded here so the next reader knows it was
considered.

## 🔴 What the sabotage found about S2

"This order has no rows" is satisfied by a query that returns nothing at all. Dropping
`where: { orderId }` from both the page and the count reddened **nothing** until the scenario grew a
second order that _does_ have a history. With that fixture both sabotages redden it.

The general form is the same one the membership bundle's pagination scenario hit: **an emptiness
assertion over a database that is empty anyway is an assertion about nothing.** The fixture has to
contain the rows the filter is supposed to exclude.

## 🔴 The declared filters were accepted and ignored (#1127)

The querystring spreads `orderReopenListContract.queryProperties`, so the document offered `sort`,
`createdFrom`/`createdTo`, `ids` and `notIds`. `listOrderReopens` took `page` and `pageSize` and nothing
else, so `?sort=-createdAt` answered oldest first and every bound answered every row. The service now
resolves the contract and applies its `where` under `AND` beside the organisation narrowing. S8 fixes
the two rows a month apart so a bound between them is unambiguous. Two reopens made inside one test
share a millisecond, and a bound between them would prove nothing.

## Not applicable

- `round-trip`, `conflict` — a read.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.

## Scenarios

| #   | Given / When                                                                       | Then                                                                                                                                                    | Class     |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| S1  | The reopen history of another organisation's order                                 | 200 with no rows, though the rows exist — fixed by #1052; credited to `#1052 — serves no rows of another organisation's history, though the rows exist` | ownership |
| S2  | An order with no reopens                                                           | 200 with `reopens: []` and `total: 0`, never a 404                                                                                                      | list      |
| S3  | 🔴 An id that was never issued                                                     | 200 with an empty page — the handler never resolves the order, so "no rows" and "no such order" are one answer                                          | notfound  |
| S4  | Two reopens, `?page=1&pageSize=1`                                                  | oldest first, `total: 2`, the actor resolved beside the id — credited to `returns the history paginated, with the operator resolved beside their id`    | list      |
| S5  | The serialised body                                                                | no credential material at any depth                                                                                                                     | pii       |
| S6  | No cookie, then a garbage token                                                    | 401 both times                                                                                                                                          | unauth    |
| S7  | An admin holding neither grant                                                     | 403 — credited to `refuses an admin holding neither grant every one of the three routes`                                                                | forbidden |
| S8  | 🔴 Two reopens a month apart; `?sort=-createdAt`, each date bound, `ids`, `notIds` | each applied, and `total` counts the filtered set — they were accepted and ignored until #1127                                                          | list      |
