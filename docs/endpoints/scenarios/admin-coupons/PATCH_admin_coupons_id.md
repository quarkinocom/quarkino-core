---
id: PATCH /admin/coupons/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/coupons.test.ts
dependsOn:
  - POST /admin/coupons/
settings: []
i18n: error messages only
notes: "#830 closed: a `rules` edit the rulebook governs is a 409 naming the rulebook, and the payload carries `rulebookPublishedVersionId` so an operator can tell which regime a coupon is in. #828 closed: an edit whose rule config is mistyped is a 400 and the stored rules do not move."
---

# PATCH /admin/coupons/{id} — changing a live promotion

- **Tier:** 4 · **Auth:** admin (`coupons.edit` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/coupons.test.ts`

## 🔴 The field that did nothing, half the time — now a 409 (#830)

`updateCouponForAdmin` writes `Coupon.rules` and stops. The redemption path resolves its rules in
`resolveRules`, which prefers, in order: the version frozen on the redemption, then the rulebook's
**current published version**, and only then `Coupon.rules`. So this endpoint's `rules` field is the
last of three, and it is reached only when the first two are absent.

Measured on one coupon, halving a discount from 50% to 5%:

| The coupon's rulebook     | `PATCH rules` answers | What a cart is actually discounted |
| ------------------------- | --------------------- | ---------------------------------- |
| never published           | 200                   | 5% — the edit takes effect         |
| **one published version** | **200**               | **50% — the edit reaches nothing** |

Both rows also echoed the new rules back, and a following `GET /admin/coupons/{id}` reported them
too. Every surface an operator could look at said the promotion had been changed.

**The second row is a `409 coupon.rules_governed_by_rulebook` now, naming the rulebook.** The two
alternatives were editing the rulebook's draft — kinder, and it changes what `PATCH` means without
saying so, because a draft still needs publishing and the operator leaves believing the rate has
changed — and "at minimum, stop echoing a value that decides nothing". A refusal that says where to
go is the smallest answer that cannot be misread.

The refusal is only honest because the payload now says which row of that table a coupon is in:
`rulebookId` and `rulebookPublishedVersionId` are on every coupon response, and
`rulebookPublishedVersionId: null` is the ONLY state in which `rules` is what the cart evaluates. A
409 pointing at `POST /admin/coupon-rulebooks/{id}/publish` would otherwise name an endpoint whose id
this API never disclosed — a second dead end in place of the first.

The `Coupon.rules` column's own comment in `prisma/schema/` said it was "read by NOTHING", which
was not true — `resolveRules` reads it as the last fallback, and that sentence is why the endpoint
looked harmless. The comment is corrected, and
`test/endpoint/_meta/coupon-rules-readers.test.ts` now pins the reader set, so a future "the column is
dead, drop it" fails there first rather than in production a release later.

## What the endpoint does get right

The money already taken is safe, and for a structural reason rather than a careful one:
`Order.discountCents` and `Order.couponCode` are plain columns snapshotted at placement, and
`OrderCoupon.couponId` is deliberately **not** a foreign key. So halving a coupon, renaming its code,
or deleting it outright leaves a settled order exactly as it was — S9 and S10 assert all three,
because "the order is unaffected" is the kind of property that holds until somebody adds a relation.

## The config is checked here too, and the stored rules do not move (#828)

`updateCouponForAdmin` calls the same `validateCouponRules` the create does, so every refusal in
`POST /admin/coupons`' S17 is a refusal here — including the undeclared key, which is the shape that
used to turn an edit into an uncapped coupon. S12 asserts the half a status code cannot: the row still
holds exactly what it held. An edit refused after a partial write would be worse than the edit.

## The rename is a rename

`code` is trimmed and upper-cased on the way in, so `"  renamed  "` becomes `RENAMED` and the old code
stops resolving. That means a rename can collide case-insensitively with another coupon, and S4
asserts the 409 for both spellings — the interesting half being that neither row moves, because a
failed rename that left the target changed would be worse than the collision.

| #    | Given / When                                                            | Then                                                                                   | Class                 |
| ---- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------- |
| S1   | `{ isActive: false }` on a described coupon                             | 200; only `isActive` moves, and the row confirms code, description and rules unchanged | happy + round-trip    |
| S2   | `{ code: "  renamed  " }`                                               | 200 with `RENAMED`; persisted upper-cased, and the old code resolves to nothing        | happy + round-trip    |
| S3   | `{ description: null, rules: [] }`                                      | 200; both clear to their empty forms rather than being ignored                         | round-trip            |
| S4   | 🔴 renaming onto a taken code, as `TAKEN` then as `taken`               | 409 both; **neither** coupon's code has moved afterwards                               | conflict + round-trip |
| S5   | a `PERCENTAGE` of 200; then an empty `code`                             | 400 `BAD_REQUEST`, then 400 `REQUEST_VALIDATION`; the stored rules are untouched       | validation            |
| S12  | 💰 an edit carrying `USAGE_LIMIT {"maxTotall": 5}`                      | 400 naming the key; the stored rules are byte-for-byte what they were (#828)           | validation            |
| S6   | an id matching nothing, with a valid body and then an invalid one       | 404 both — the id is resolved before the body is judged                                | notfound              |
| S7   | no cookie; then an admin without `coupons:manage`                       | 401, 403, and the row is unchanged after both                                          | unauth + forbidden    |
| S8   | any successful update                                                   | one `coupon.update` audit row naming the actor and the id                              | round-trip            |
| S9   | a PAID order carrying the code, then the coupon halved and renamed      | the order keeps `discountCents`, `totalCents` and the code it was placed under         | round-trip            |
| S10  | the same order, then the coupon **deleted**                             | 204; the order's discount survives and its `OrderCoupon` line is still there           | round-trip            |
| S11  | 🔴 the rulebook published, then `rules` halved                          | **409** naming the rulebook; nothing written, and the cart never moved                 | conflict              |
| S11b | no published version, then `rules` halved                               | 200, and the cart is discounted at the new rate                                        | round-trip            |
| S11c | one governed coupon and one legacy one, read through `GET` and the list | `rulebookPublishedVersionId` tells them apart on both surfaces                         | round-trip            |

**Not applicable:** `list`, `ownership` (organisation-scoped, not per-operator), `feature-gate`,
`locale`, `pii` (no user object), `ratelimit` (admin default tier).
