---
id: POST /admin/orders/{id}/coupons/{code}/release
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: ["GET /admin/orders/{id}"]
settings: []
i18n: error messages only
notes: "Its own capability — `coupons.release.create`, deliberately NOT granted by `coupons:manage` (#284 AC6): editing the code list and forgiving a customer's redemption are different powers."
---

# POST /admin/orders/{id}/coupons/{code}/release — giving a redemption back

- **Tier:** 3 · **Auth:** admin (`coupons.release.create`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## The behaviour is thoroughly covered already

`test/integration/coupon-release.test.ts` carries twelve scenarios, and they are the good kind:
restoring the redemption and putting the discount back on the total, restoring _that customer's own_
entitlement rather than only the global count, permitting a paid order and surfacing the difference as
owed while charging nothing, giving back **only what the code took and never the discretionary
slice**, a coupon whose campaign has ended, refusing a code the order does not carry, being a no-op
rather than an error when the code is already gone, restoring exactly one use when two operators
release the same redemption, proving it genuinely blocks on the order's row lock rather than merely
interleaving, refusing a draft and pointing at the desk, and holding `timesUsed` equal to the derived
count across a seeded corpus.

None of that is repeated here. The row-lock scenario in particular is the shape this programme asks
for — it proves the _mechanism_, not just that two concurrent calls happened to produce one result.

## What is left for the endpoint

The route's own contract: the capability that guards it, and the two path parameters. The capability
is the interesting one, because it is deliberately _not_ implied by `coupons:manage` — the person who
edits the code list is not automatically the person who may forgive a redemption on a specific
customer's order. S3 asserts that separation directly.

`reason` is a required body field. A release is a discretionary act against a customer's account and
the reason is what makes it auditable, so a release without one is refused before anything moves.

| #   | Given / When                                                       | Then                                                              | Class              |
| --- | ------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------ |
| S1  | an order carrying the code, with a reason                          | 200; the redemption is gone and the coupon's count has fallen     | happy + round-trip |
| S2  | no `reason`; then an empty one                                     | 400 `REQUEST_VALIDATION` naming `reason`; nothing released        | validation         |
| S3  | 🔴 an admin with `coupons:manage` but not `coupons.release.create` | 403 — editing the code list does not grant forgiving a redemption | forbidden          |
| S4  | an unknown order id; then a code the order does not carry          | 404; then a refusal that changes nothing                          | notfound           |
| S5  | no cookie; a customer                                              | 401, 403                                                          | unauth + forbidden |
| S6  | 🔴 a closed order                                                  | **409** `order_payment.order_closed`; the total and count unmoved | conflict           |

S6 is in `coupon-release.test.ts` (#9, F-112). Releasing the code puts its discount back on the total,
so the customer owes more: money moves. A closed order belongs to a settled period, and the check is
read under the order's row lock so a close that lands first is seen. The concurrent release is proved
by the row-lock scenario in the same file.

**Not applicable:** `list`, `ownership`, `feature-gate`, `locale`, `pii`, `ratelimit`.
