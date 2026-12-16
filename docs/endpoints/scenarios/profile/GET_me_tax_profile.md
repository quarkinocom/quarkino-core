---
id: GET /me/tax-profile/
auth: user
feature: "—"
test: test/endpoint/account/tax-profile.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "Every key is present with a null or a false, never absent — a form renders this, and absent leaves a checkbox indeterminate. The owner sees their own VAT number unmasked, deliberately."
---

# GET /me/tax-profile/ — scenarios

- **Auth:** user · **Feature:** none (see below)
- **Test:** `test/endpoint/account/tax-profile.test.ts`

## The session selects the row; there is no id anywhere

The route takes no parameter — `getMyTaxProfile` reads `request.user.userId`. So the ownership
question here is not "is this row mine" but "is the session what chose it", and S3 asserts it by
having a second customer save a profile and checking the first still reads empty. That is a weaker
attack surface than an id-bearing endpoint and it is worth saying so rather than leaving the thin
`ownership` section looking like an omission.

## Absent and null are different things to a form

A profile that has never been saved still returns every key, filled with `null` or `false`. This is
rendered as a form, and a missing key leaves a checkbox in an indeterminate state — the customer
cannot tell "not a business" from "we never asked". S1 asserts the complete shape, and also that
**reading creates no row**: a customer who never had tax details should not acquire an empty record
by visiting the page.

## The owner sees their own number in full, and that is deliberate

`describeCustomerTaxProfile` masks the VAT id unless `reveal` is set, and this route passes
`reveal: true`. They typed the number; hiding it back from them would only stop them spotting a typo.
The masking exists for views where somebody **else** is looking.

Recorded because a reader who meets `maskVatId` first will assume this route should be using it and
"fix" the omission.

## Not feature-gated, and there is no flag it could be gated on

`/me/tax-profile` is registered without `featureGated`. Checked rather than assumed, because the
sibling wallet surface **is** gated and because the cart lane found a route gated on the wrong flag
name (#839). The feature registry has no `tax` key at all, and `/admin/tax` is ungated for the same
reason: tax is core, not an optional module.

The consequence worth naming: on a content-only instance with `catalog`, `cart` and `checkout` all
off, `/me/tax-profile` still answers 200 with an empty profile. That is harmless — it reveals
nothing and stores nothing — but it is a decision, not an accident, and if a `tax` feature is ever
added this route is one of the two that must be wrapped.

| #   | Given / When                                     | Then                                                                   | Class     |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------- | --------- |
| S1  | a customer who has never saved anything          | 200; every key present, null/false; **no row created** by reading      | happy     |
| S2  | a second input — a customer with a saved profile | 200; the saved business name and flag come back                        | happy     |
| S3  | 🔴 another customer has saved a profile          | mine still reads empty — the session, not a parameter, selects the row | ownership |
| S4  | no cookie, then a garbage token                  | 401 both times                                                         | unauth    |
| S5  | 🔴 the serialised body                           | no credential material, and no user id                                 | pii       |

**Not applicable:** `validation` (no body, no query), `forbidden` (the session is the
authorisation), `notfound` (no id — an unsaved profile is an empty one, S1), `conflict` (idempotent
read), `list`, `feature-gate` (no feature — see above), `locale` (a business name and a VAT number
are the customer's own text and are never translated), `ratelimit` (the `authenticated-read` tier,
100/minute keyed by actor).
