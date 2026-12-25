---
id: GET /me/orders/counts
auth: user
feature: "—"
test: test/endpoint/orders/my-orders.test.ts
dependsOn:
  - POST /auth/otp/verify
settings:
  - "rate limit: authenticated-read tier, by actor"
i18n: n/a
notes: "The counts a storefront's order tabs show, one per workflow group, over what `GET /me/orders/` shows."
---

# GET /me/orders/counts — scenarios

- **Auth:** user · **Test:** `test/endpoint/orders/my-orders.test.ts`

## What this endpoint is for

The badge on each tab of an order history ("to pay 1", "on the way 2") without reading every page of
the list. One grouped read over the reader's orders, cut by the same visibility rule the list uses,
so a draft an operator is building is not counted, and each state is counted in the group its row
declares. Every group is present, zero included, so a client draws the tabs from the answer.
`total` is the list's own `total` with no `category`. An order in a state the workflow no longer has
is in `total` and in no group, as a list filtered by any group leaves it out.

| #   | Given / When                                                    | Then                                                                                                               | Class  |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------ |
| S1  | 🔴 orders in four states, a draft, and another customer's order | 200; `{PENDING: 1, PROCESSING: 2, COMPLETED: 0, CANCELLED: 1, REFUNDED: 0}`, `total` 4, the list's total; no-store | happy  |
| S2  | no cookie                                                       | 401                                                                                                                | unauth |

**Not applicable:** `notfound`, `validation` (nothing is named), `conflict`, `round-trip` (a read),
`forbidden` (the counts are the reader's own; S1 counts another customer's order nowhere), `locale`
(no text), `ratelimit` (the `authenticated-read` tier, as `GET_me_orders.md`).
