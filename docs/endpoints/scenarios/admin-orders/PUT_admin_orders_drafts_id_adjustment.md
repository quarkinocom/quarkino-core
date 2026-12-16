---
id: PUT /admin/orders/drafts/{id}/adjustment
auth: admin
feature: "—"
test: test/endpoint/admin/order-desk-judgement.test.ts
dependsOn: [POST /admin/orders/drafts]
settings: []
i18n: error messages only
notes: "The capability IS the control — the owner removed the ceiling (D39.1) — so the reason, the audit and the alert are what remain. Two refusals for a missing reason, from two layers."
---

# PUT /admin/orders/drafts/{id}/adjustment — a discount nobody published

- **Tier:** 3 · **Auth:** admin (`order_desk.edit`, and `order_desk.discounts.create` for the money)
- **Test:** `test/endpoint/admin/order-desk-judgement.test.ts`

## Two inputs, not one golden case

An amount and a percentage are different code paths into one endpoint: a percentage is stored
**resolved** rather than re-applied against a base that may move, which is `order-desk-pricing.test.ts`
AC5 and is referenced rather than repeated. S1 and S2 here assert both arrive.

## The reason is refused twice, by two layers, and both matter

`draftOrderAdjustmentBodySchema` requires `reason`, so an **absent** one is 400 from Fastify. The
service separately refuses an **empty** one — `order-desk-pricing.test.ts` AC9, _"a reason is
mandatory, and refused at the SERVICE"_. S3 asserts the first and says where the second lives, because
a test that accepted either status would pass with the schema check deleted.

`order-desk-pricing.test.ts` also carries the parts that are about money rather than about the
endpoint: the discretionary slice separable from what a code took off, the awkward-amount corpus
reconciling to the cent, the clamp that never goes negative, the audit with the totals before and
after, and the adjustment and the override staying distinct instruments.

| #   | Given / When                                | Then                                 | Class               |
| --- | ------------------------------------------- | ------------------------------------ | ------------------- |
| S1  | `{ amountCents: 5000, reason }`             | 200; the total falls by exactly 5000 | happy + round-trip  |
| S2  | `{ percent: 10, reason }`                   | 200; the total falls                 | happy               |
| S3  | no `reason`                                 | 400; `discountCents` is still 0      | validation          |
| S4  | a negative amount; `percent: 101`           | 400 both                             | validation          |
| S5  | no `If-Match`; an unknown draft; the actors | 400; 404; 401; 403                   | validation + unauth |

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`, `notfound`
(covered in S5), `conflict` (the version conflict is asserted once, on the lines endpoint).
