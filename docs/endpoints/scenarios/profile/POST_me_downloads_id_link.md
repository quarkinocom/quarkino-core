---
id: POST /me/downloads/{id}/link
auth: user
feature: "—"
test: test/endpoint/account/me-downloads.test.ts
dependsOn:
  - GET /me/downloads
settings: []
i18n: refusals are message keys
notes: "🔴 A capability mint wearing a list's clothes: it returns an unforgeable token that outlives the request, which is why it is `metered` and the list beside it is not."
perf:
  notBenchable: "metered — 30 an hour per actor; a load test measures the limiter, and each call mints a capability"
---

# POST /me/downloads/{id}/link — scenarios

- **Auth:** user; the entitlement id is the only input and the owner comes from the session
- **Test:** `test/endpoint/account/me-downloads.test.ts`, beside `test/integration/downloads-library.test.ts`

## The two failures worth more than the rest of the surface

Reaching somebody else's entitlement, and an allowance that quietly resets when a new link is minted.
The second is the subtle one: every test of "can I download my file" passes while `download_limit`
means nothing to anybody willing to click twice.

Both are already proved in `test/integration/downloads-library.test.ts` — the allowance over the
**stored row** after a re-issue, and the old token refused the instant a new one exists. This document
does not restate them; see the audit table in the list endpoint's document for the full map. What the
endpoint file adds is the class matrix around them, and one extension worth its own line below.

## 🔴 Four reasons to be invisible, and they must be one answer

The 404 identity is the security property of this endpoint, and the existing test proves it for two
causes: a stranger's id and an invented one. There are **four** ways to be invisible — a revoked
grant, a grant with no order, a grant on a guest's order, and an id nobody has — and a body that
differed by one word for any of them would be an oracle. So the scenario here asserts all four
bodies against **each other**, not against 404.

Three clauses do the work, not four. `entitlementWhere` reads
`{ revokedAt: null, orderId: { not: null }, order: { is: { userId } } }`, and the sabotage run showed
that removing `orderId: { not: null }` changes nothing: a relation filter on a nullable relation
already excludes the rows whose relation is null, so a lead grant is refused by the ownership clause
rather than by the clause that appears to be about it. The extra clause is belt-and-braces and says
what it means, which is worth keeping — but a scenario cannot tell the two apart, and this note is
here so nobody reads a green test as proof that the clause is load-bearing.

## The allowance is guarded twice

The service refuses when `usedCount >= maxUses || usedAt`, and `reissueGrant`'s statement matches
only `revokedAt: null, usedAt: null`. Either alone holds for the ordinary path, which means a
scenario asserting the 409 cannot tell which one answered. The pair is deliberate — the statement
guard is what makes two concurrent mints against the same last download safe — and it is recorded
here because a sabotage of one leaves the scenario green, which reads exactly like a test that does
not work.

## Scenarios

| #   | Given / When                                                                  | Then                                                                                                                     | Class      |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------- |
| S1  | A live entitlement, minted                                                    | 200 `{ url, expiresAt, remainingUses, issueCount }`; the row's token hash changes, its expiry moves, `issueCount` climbs | happy      |
| S2  | A **different input**: a second mint (AC2)                                    | a different token again; `issueCount` 3; there is never a second live token for one purchase                             | round-trip |
| S3  | 🔴 A purchase with one of three downloads spent (AC3)                         | the row's `usedCount` is **unchanged** and `remainingUses` still says two                                                | round-trip |
| S4  | 🔴 A spent allowance (AC3)                                                    | 409, and the row's token hash is untouched — no link was minted                                                          | conflict   |
| S5  | 🔴 A stranger's id, an invented id, a revoked grant, a lead grant (AC1)       | four 404s whose bodies are **identical to each other**                                                                   | notfound   |
| S6  | 🔴 A grant on an order with no `userId` (AC7)                                 | the same 404 — a guest's purchase reaches no library and no mint                                                         | ownership  |
| S7  | 🔴 An expired link (AC4)                                                      | 200, and the new expiry is in the future — expiry is not a dead end                                                      | happy      |
| S11 | 🔴 A purchase whose window has closed (F-134), in `downloads-library.test.ts` | 409 `downloads.window_closed`; near the end a link stops with the window                                                 | conflict   |
| S8  | No credentials, then a garbage token                                          | 401 twice, and nothing minted                                                                                            | unauth     |
| S9  | 🔴 The 200 body                                                               | the token is in the URL because that is the point; no hash, no email, no request ip, no storage key                      | pii        |
| S10 | 🔴 The generated spec (AC8)                                                   | the mint declares `x-rate-limit-tier: metered`; the list beside it declares `authenticated-read`                         | ratelimit  |

**Not applicable:** `validation` — the only input is a path id, and a malformed one is the 404 of S5.
`forbidden` — ownership answers 404 by design, and a 403 would confirm the id exists. `list`,
`locale`, `feature-gate`.
