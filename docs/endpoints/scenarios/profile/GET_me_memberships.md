---
id: GET /me/memberships
auth: user
feature: "—"
test: test/endpoint/account/memberships.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Was the only one of the three membership reads that returned 200 (#889, now fixed). Its wrapper is the shape the other two adopted."
---

# GET /me/memberships — scenarios

- **Auth:** user
- **Test:** `test/endpoint/account/memberships.test.ts`

## Why this endpoint works and its two siblings do not

The service layer returns wrapper objects: `{ subscriptions: [...] }` from `listOwnSubscriptions`,
`{ subscription: {...} }` from `readOwnSubscription` and `setAutoRenew`. This route's response
schema, `subscriptionListResponseSchema`, has the `subscriptions` wrapper. The other two declare
`subscriptionResponseSchema`, which is the **unwrapped** subscription with seven required fields —
so fast-json-stringify is handed an object with none of them and throws, and both endpoints answer
500 on every success (**#889**, fixed in wave 5 by giving them this route's envelope).

That makes this list the only place a customer can see a membership at all, which changes what the
tests here have to prove. Acceptance criterion 3 of #772 — being in grace is visible and distinct
from being fully active, with the date grace ends — is satisfiable **only** here today.

## Grace is derived, not stored, and it is deliberately on the wire

`isInGrace(row, at)` is `status === "ACTIVE" && at > endsAt && at <= graceEndsAt`. A membership in
grace still reports `status: "ACTIVE"`, because it still confers access. Without `inGrace` on the
response, "still active" and "past the end date but inside the grace window" would be the same
three fields, and M48 T48.2b AC10 exists to stop that. `graceEndsAt` rides alongside so the client
can say _when_, not just _that_.

The pair is the assertion: S2 and S3 differ only in the dates, and both are checked, because a
serialiser that dropped `inGrace` entirely would leave a test that only looked at the grace case
green.

## What the caller cannot reach

There is no parameter here naming a customer — no query, no path segment, no body — so `userId`
comes from the session and from nowhere else. That is the strongest form of AC 1 available: not a
check that can be got wrong, but the absence of anything to point elsewhere. S5 asserts it with two
real actors anyway, because "there is nothing to point at" is a property of today's route file.

| #   | Given / When                                                     | Then                                                                                       | Class     |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------- |
| S1  | two memberships, one purchased and one granted                   | 200; both, newest first, each with `planKey`, `status`, `startsAt`, `source`               | happy     |
| S2  | 🔴 `endsAt` yesterday, `graceEndsAt` tomorrow, status ACTIVE     | `inGrace: true` **and** `graceEndsAt` set — AC 3                                           | happy     |
| S3  | 🔴 `endsAt` in December, no grace window                         | `inGrace: false` and `graceEndsAt: null` — distinguishable from S2 on the same `status`    | happy     |
| S4  | a cancelled membership                                           | still listed, with `cancelledAt` and its dates; the list is history, not just what is live | list      |
| S5  | 🔴 customer B lists while customer A holds memberships           | B sees only B's; none of A's ids appear                                                    | ownership |
| S6  | an account with no memberships                                   | 200 `{ subscriptions: [] }`                                                                | list      |
| S7  | 🔴 a membership held by a user with a password and a stored card | no `passwordHash`, `twoFactorSecret`, `mandateId` or `providerToken` in the whole body     | pii       |
| S8  | no cookie, then a garbage token                                  | 401 both times, same envelope                                                              | unauth    |
| S9  | `Accept-Language: fa`, then an unknown locale                    | `Content-Language: fa`; the unknown one degrades to `en` with 200, never 500               | locale    |

**Not applicable:** `validation` (no body, no query, no path parameter), `round-trip` (read-only),
`forbidden` (any authenticated customer may read their own; there is no capability to lack),
`notfound` (takes no id), `conflict`, `feature-gate` (memberships are not behind a flag),
`ratelimit` (app default; nothing bespoke here).
