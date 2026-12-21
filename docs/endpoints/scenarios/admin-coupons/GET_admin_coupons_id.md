---
id: GET /admin/coupons/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/coupons.test.ts
dependsOn:
  - POST /admin/coupons/
settings: []
i18n: error messages only
notes: "The 404 is identical for an id that never existed and one deleted a moment ago — deliberately. It is also what a non-root organisation gets for the coupon it just created (#826)."
---

# GET /admin/coupons/{id} — one code

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Tier:** 4 · **Auth:** admin (`coupons.view` ← `coupons:manage`)
- **Test:** `test/endpoint/admin/coupons.test.ts`

## The narrowing is in the repository, and the 404 is doing two jobs

`findCouponById` uses `findFirst({ where: { id, ...whereForOrg("own_org", organizationId) } })` rather
than `findUnique({ where: { id } })`, even though the id is unique on its own. The comment in the
repository says why: a caller must not learn that another organisation's coupon exists by getting a
different answer for a real id than for a made-up one.

That is the right design, and it is also what makes #826 hard to notice. A coupon created by a
non-root organisation lands in the root organisation, so this endpoint answers 404 for it — which is
the correct behaviour for a foreign row and the wrong behaviour for one the caller just created. The
narrowing is not the defect; it is the surface the defect appears on.

## The two 404s must be the same bytes

S3 asserts that a deleted coupon and an id that never existed produce an identical envelope. A
difference between them — a distinct message, a distinct code — is a probe: a caller who can tell
"deleted" from "never existed" can enumerate which codes a shop once ran. The two paths reach the
same `NotFoundError({ messageKey: "coupon.not_found" })`, and S3 is what pins that.

## What is absent, and why the absence is the finding

The response is `id, code, description, isActive, rules, timesUsed, createdAt, updatedAt`. There is no
`rulebookId` and no marker saying whether a published version exists.

Two coupons that looked identical through this endpoint behaved differently: one whose `rules` decide
its discount, and one whose published rulebook version silently overrides them. An operator reading
this response had no way to tell which they were holding — the second half of **#830**, and S5 said in
so many words that it was the assertion that would fail when it was fixed. It did.

The response carries `rulebookId` and `rulebookPublishedVersionId` now.
`rulebookPublishedVersionId: null` is the only state in which `rules` beside it is what the cart
evaluates; with a version, `rules` is a retained column and the terms live on the version. Neither is
a leak — both name rows in the operator's own instance, on a surface that already requires
`coupons:manage` — and without them the `PATCH`'s new 409 would point at an endpoint this API never
mentions.

| #   | Given / When                                                        | Then                                                                                                       | Class              |
| --- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a coupon with two rules, one gate and one effect, and a description | 200; every authored field returns, **including the nested rule configs**                                   | happy              |
| S2  | a coupon authored with no rules at all                              | 200 with `rules: []` — an empty array, never `null`                                                        | happy              |
| S3  | 🔴 an id that never existed, and one deleted a moment ago           | 404 both, and the two envelopes are equal byte for byte                                                    | notfound           |
| S4  | no cookie; then an admin without `coupons:manage`                   | 401, then 403                                                                                              | unauth + forbidden |
| S5  | 🔴 any coupon                                                       | no credential material; `rulebookId` and `rulebookPublishedVersionId` say what decides the discount (#830) | pii                |

**Not applicable:** `validation` (the only input is a path id, and any string is well-formed),
`round-trip` (no write), `conflict`, `ownership` (organisation-scoped, not per-operator),
`feature-gate`, `locale`, `list`, `ratelimit` (admin default tier).
