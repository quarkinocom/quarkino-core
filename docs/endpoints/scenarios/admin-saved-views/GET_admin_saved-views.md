---
id: GET /admin/saved-views/
auth: admin
feature: n/a
test: test/endpoint/admin/saved-views.test.ts
dependsOn:
  - POST /admin/saved-views/
settings: []
i18n: n/a
notes: "AC 4 holds structurally, not defensively: `query` is OPAQUE. The service stores it, caps its size and returns it, and never interprets it — so it cannot be a side channel, and the scenario asserts the carrying rather than sampling the output."
---

# GET /admin/saved-views/ — the views visible for a resource

- **Auth:** admin (per-resource capability, e.g. `orders` → `orders:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/saved-views.test.ts`

## Already covered elsewhere

`test/integration/admin-saved-views.test.ts` (M21 T21.4) proves the whole visibility matrix: a
`PRIVATE` view is invisible to another admin, `ALL` is visible to any admin holding the resource
capability and to nobody without it, and `ROLE` is visible only to admins sharing the owner's role.
`test/integration/saved-view-ownership.test.ts` proves what erasure does to a shared view whose
author is gone. None of it is repeated.

## AC 4, and why it is answered by the architecture

> A view whose filter references a resource the caller cannot see is rejected or filtered per
> contract rather than becoming a data-leak side channel.

It cannot become one, and the reason is worth stating precisely because it is structural rather than
defensive. **`query` is opaque.** The service stores it, caps its size, and returns it. It never
interprets it. The panel replays it as query parameters against the resource's own list endpoint,
which applies the caller's own authorisation — so a filter naming something the caller cannot see
produces the caller's own 403 or their own narrower result, from the endpoint that owns that rule.

The visibility of the _view_ is gated separately, by the resource capability, on this endpoint.

So the property worth asserting is that the blob is **carried, not filtered**: S1 stores a nested
object with an operator, an array and a date bound, and asserts it comes back identical. A service
that started interpreting the query is the change that would make AC 4 a real question, and this is
the scenario that would notice.

## The 403 that other scenarios lean on

S4 is the read side of `assertResourceAllowed`, and it is asserted as the **precondition** inside
every 🔴 scenario for #940 elsewhere in this bundle. Without it, "this admin could still delete the
view" reads as though the admin had no restrictions at all.

## Report favourites: the one resource gated view by view (#406)

`resource=reports` holds report favourites. The query is `{ reportKey, …the report's own query }`,
and it is the one place the service reads a view's query. There is no reports capability to gate
the screen on: each report has its own permission (`orders.report`, `inventory_cost.report`, …). So
a favourite is listed only while the caller may run its report, and the narrowing is in the query,
so `total` counts only those (S7). Shared favourites follow the same rule for every colleague (S8).
An admin who can run no report gets an empty list rather than a 403 (S9).

On every write, a favourite the caller can no longer reach answers the 404 of an id that is not a
view. A 403 would confirm that the report exists and is withheld, which the report catalogue hides
(#998). The export path answers the same 404.

## Scenarios

| #   | Class       | Expect                                                                                                                |
| --- | ----------- | --------------------------------------------------------------------------------------------------------------------- |
| S1  | happy · pii | 200 — the query blob comes back exactly as it went in                                                                 |
| S2  | list        | 200 — `mine` separates own views from shared ones                                                                     |
| S3  | validation  | 400 — a resource nobody declares                                                                                      |
| S4  | forbidden   | 403 — an admin without this resource's capability                                                                     |
| S5  | unauth      | 401 — no cookie                                                                                                       |
| S6  | happy       | 200 — `resource=reports` lists a favourite with its report and the report's own query (#406 R1)                       |
| S7  | ownership   | 🔴 200 — a favourite whose report the caller can no longer run is not listed, and `total` does not count it (#406 R3) |
| S8  | ownership   | 🔒 200 — a shared favourite reaches a colleague only if they may run its report (#406 R4)                             |
| S9  | happy       | 200 — an admin who can run no report sees no favourites, and is not refused the screen (#406 R5)                      |

## `withCounts` (#147)

`?withCounts=true` adds `count` to each view: the `total` of the view's own list (`GET /admin/users`,
`/admin/orders`, …) for the view's `query.filters`, got by running that list with the caller's own
credentials, so the count honours the same permission and organisation scope as the list. At most 20
views of a page are counted, each with a two-second limit. `count` is `null` for the rest, for a failure
or timeout, for a report favourite and for a query that is not in the named shape `{ filters, sort,
columns }`. Test: `test/endpoint/admin/saved-view-lists.test.ts`.
