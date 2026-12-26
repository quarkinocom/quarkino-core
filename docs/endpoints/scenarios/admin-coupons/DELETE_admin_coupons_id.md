---
id: DELETE /admin/coupons/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/coupons.test.ts
dependsOn:
  - POST /admin/coupons/
settings: []
i18n: error messages only
notes: "A hard delete that reaches only the coupon: the rulebook survives it (`Restrict`), and so does every settled order's discount, because `OrderCoupon.couponId` is not a foreign key."
perf:
  notBenchable: "the row is gone after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/coupons/{id} — removing a code

- **Tier:** 4 · **Auth:** admin (`coupons.destroy` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/coupons.test.ts`

## Smaller blast radius than the neighbouring deletes in this milestone

`DELETE /admin/shipping/slots/{slotId}` cascades every booking ever made on the slot. This one
reaches one row. Two relations decide that, and they point in opposite directions:

- **`Coupon.rulebook` is `Restrict`.** The arrow runs the other way — a rulebook cannot be deleted
  while a code points at it — so deleting the code leaves the promotion behind. An operator who
  removes their last influencer code still has the terms it was built from. S2 asserts the rulebook
  outlives its coupon, which is worth pinning precisely because it reads like the thing that would
  cascade.
- **`OrderCoupon.couponId` is not a foreign key at all**, deliberately, so a settled order's
  redemption line does not go with the coupon. Together with `Order.discountCents` and
  `Order.couponCode` being plain columns, that means deleting a coupon cannot change what anyone was
  charged. S10 in the `PATCH` document asserts the same property from the other side.

🔴 The redemptions of the code **do** go with it: `CouponRedemption.coupon` is `Cascade`, and the limits
count that ledger. So the uses of a deleted code leave its own limits and those of its promotion, and a
code of the same name made afterwards starts from none. An order keeps what it was charged and the code
it names. Switch a code off (`isActive: false`) to keep its uses counted.

## Not idempotent, and that is the right way round here

`deleteCouponForAdmin` reads the coupon first and throws `NotFoundError` when it is gone, so a second
DELETE is a 404 rather than another 204. Compare `DELETE /admin/shipping/methods/{id}/window`, which
uses `deleteMany` and succeeds either way. The difference is a judgement about who is repeating the
request: an operator clicking a window delete twice has not made an error, and an operator repeating
a _coupon_ delete is far more likely to be on the wrong id than to be clicking twice.

## 🔴 The loser of a race gets a 500 (#842)

`deleteCouponForAdmin` reads the coupon and then calls `deleteCoupon`, whose `prisma.coupon.delete`
throws **P2025** when the row went in between — and nothing between there and the error handler turns
that into the documented 404.

This has not been _observed_ failing here: the concurrent form passed eight runs out of eight, while
the identical shape on `DELETE /admin/campaigns/{id}` produced `[204, 500]`. It is skipped anyway,
because it is the same code and a test that passes on timing is not a guard. **S4b** asserts the
mechanism directly and deterministically instead, on the repository call a concurrent loser lands on.

The contrast worth carrying away is with `POST /admin/coupons`, which survives the same race: its
service catches the unique violation and maps it to a 409. The guard exists in this codebase; three
siblings are missing it, which is why #842 is one issue rather than a request for a new mechanism.

| #   | Given / When                                           | Then                                                                                  | Class              |
| --- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------ |
| S1  | a coupon that exists                                   | 204 with an empty body; the row is **gone**, not tombstoned, and the list total drops | happy + round-trip |
| S2  | 🔴 the same delete                                     | the coupon's rulebook is still there — `Restrict` points the other way                | round-trip         |
| S3  | DELETE the same id again; and an id that never existed | 404 both, and the two envelopes are equal byte for byte                               | notfound           |
| S4  | 🔴 two DELETEs of one id, concurrently                 | one 204 and one **404** — **skipped, #842** (the campaign twin answers 500)           | conflict           |
| S4b | 🔴 the repository's own delete on a vanished row       | it rejects with a raw Prisma `P2025` that nothing maps — the deterministic half       | conflict           |
| S5  | no cookie; then an admin without `coupons:manage`      | 401, 403, and the coupon is still there after both                                    | unauth + forbidden |
| S6  | any successful delete                                  | one `coupon.delete` audit row carrying the id — the only remaining trace of the code  | round-trip         |

**Not applicable:** `validation` (no body; any path string is well-formed), `list`, `ownership`
(organisation-scoped, not per-operator), `feature-gate`, `locale`, `pii`, `ratelimit` (admin default
tier).
