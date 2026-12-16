---
id: PUT /admin/orders/drafts/{id}/price-lock
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "The lock freezes PRICES, not arithmetic — tax and totals still recompute, and a NEW line still takes the current catalogue price. Both halves are in `order-desk-locks.test.ts`."
---

# PUT /admin/orders/drafts/{id}/price-lock — freezing what was quoted

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## What the lock is for, and what it deliberately does not do

"The lock protects what was quoted, not what has not been quoted yet." A locked draft keeps the
prices already on it while tax, shipping and the totals still recompute against those frozen figures,
and a line added **after** the lock takes the current catalogue price. Both halves are
`order-desk-locks.test.ts` AC3 and AC4, and they are the substance of the criterion — referenced, not
repeated.

What this file adds is the endpoint's own contract: who set it, when, and that clearing it works.
S1 asserts `priceLockedBy` and `priceLockedAt` because "the lock records who set it and when" is the
part an operator is later asked about, and it is a column that a working lock can perfectly well fail
to write.

| #   | Given / When                                | Then                                                 | Class               |
| --- | ------------------------------------------- | ---------------------------------------------------- | ------------------- |
| S1  | `{ priceLocked: true }`, then `false`       | 200 both; the admin id and a timestamp on the way in | happy + round-trip  |
| S2  | `{}`; `{ priceLocked: "yes" }`              | 400 both                                             | validation          |
| S3  | no `If-Match`; an unknown draft; the actors | 400; 404; 401; 403                                   | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `conflict`.
