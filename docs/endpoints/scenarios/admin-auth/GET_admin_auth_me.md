---
id: GET /admin/auth/me
auth: admin
feature: "—"
test: test/endpoint/admin/me-tier.test.ts
dependsOn:
  - POST /admin/auth/login
settings: []
i18n: per-locale
notes: "The DEVELOPER tier's surface, and the reason the panel can hide an item a super-admin must not see."
---

# GET /admin/auth/me — scenarios

- **Auth:** admin, any — no capability required · **Test:** `test/endpoint/admin/me-tier.test.ts`

## Two `me` endpoints, and they are not duplicates

`GET /admin/auth/me` is the **account**: identity, panel language, and the developer tier.
`GET /admin/me` is the **authorisation answer**: the resolved capability list and the organisation it
applies in, which is what the navigation is rendered from. They are documented separately, one file
over, because the second carries a cross-check the first does not need.

## The developer tier is the point

`isDeveloper` is not a label. The developer role holds 39 capabilities against super-admin's 37, and
the two it adds are the ones that must not appear to the highest ordinary operator — which makes
this payload the only place the difference is visible to a client.

`asAdminWithout` encodes the same fact from the other side: a developer-only capability cannot
produce a `forbidden` scenario, because there is no role above developer to deny it to.

## Existing coverage, referenced rather than repeated

This endpoint was already tested before T30.52, and those scenarios are **not** duplicated here — two
tests of one rule disagree the day the rule changes. `test/endpoint/admin/me-tier.test.ts` covers:

| what it asserts                                                          | why it matters                                        |
| ------------------------------------------------------------------------ | ----------------------------------------------------- |
| a developer sees `isDeveloper: true` and the developer-only capabilities | the tier reaches the client at all                    |
| a super-admin sees `isDeveloper: false` and **not** those capabilities   | the highest ordinary operator is still below the tier |
| navigation hides the developer-only item from a super-admin              | the payload and the nav tree agree                    |
| the payload carries no credential material                               | it is fetched on every panel load                     |

What T30.52 adds is in `GET /admin/me`'s document: the capability list held to what the guards
actually enforce, over every mounted admin `GET` that declares a permission.

## Not applicable

`validation` (no body, no query), `notfound`, `conflict`, `round-trip` (a read), `list`, `ratelimit`,
`feature-gate`. `forbidden` does not apply for the same reason as `GET /admin/me`: any authenticated
admin may read their own record.

| #   | Given / When                    | Then                                                                         | Class  |
| --- | ------------------------------- | ---------------------------------------------------------------------------- | ------ |
| S1  | a developer session             | 200 with `isDeveloper: true` and the developer-only capabilities             | happy  |
| S2  | a super-admin session           | 200 with `isDeveloper: false` and without them                               | happy  |
| S3  | the navigation built from each  | the developer-only item is absent for a super-admin, present for a developer | happy  |
| S4  | 🔴 the payload, scanned whole   | no credential material — it is fetched on every panel load                   | pii    |
| S5  | no cookie, then a garbage token | 401 both times                                                               | unauth |
