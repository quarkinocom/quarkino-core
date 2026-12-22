---
id: PATCH /admin/users/{id}/email
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "🔴 No pending state: the new address is the account's at once and is usable for login unverified. The previous owner IS told, after the write has succeeded, and the audit row names both addresses (#816, F-282)."
perf:
  notBenchable: "declared metered in `rate-limit-tiers.ts` — 30 an hour, because it sends a verification message on an operator's behalf. A load test measures the limiter (the harness saw 429 on every request), and every non-no-op request changes an account's identity"
---

# PATCH /admin/users/{id}/email — which address the account answers to

- **Tier:** 4 · **Auth:** admin (`users.edit` ← `users:manage`) · **Rate limit:** metered, 30 / hour
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

Changing which address an account answers to is the same question as who owns it, and this is the
sharpest endpoint in the bundle.

## The legitimate case, which is why it is shaped this way

The customer is on the phone, their address was mistyped at sign-up, and signing them out of every
device would be a worse outcome than the typo. So sessions survive the change, and `markVerified` lets
an operator who knows the address is real skip the verification mail.

Neither of those is the problem. What follows is.

## 🔴 There is no pending state (issue AC 3, #816)

The criterion says an email change "requires re-verification: the address is not usable for login until
verified, and the pending state round-trips". Measured against the code:

- `setUserEmail(id, { email, verified: false })` replaces the `email` column **immediately**;
- `pendingEmail` stays **null** throughout — the mechanism the criterion describes is not used here;
- `emailVerifiedAt` is null, and **nothing consults it** on the login path.

So the address is the account's identity from the moment the request returns, verified or not.

## 🔴 And an unverified address signs in as the same person (#816)

The whole sequence, driven over the real endpoints:

```
PATCH /admin/users/{id}/email  { "email": "elsewhere@example.test" }   → 200
POST  /auth/otp/request        { "email": "elsewhere@example.test" }   → code delivered
POST  /auth/otp/verify         { … }                                    → 200
  { "user": { "id": "<the victim's id>", "firstName": "Sofia" }, "isNewUser": false }
```

`isNewUser: false` and the matching id are what make it a takeover rather than a registration.

**The previous owner is told, and the act is on the record (#816, F-282).** The complete notification
set of a change with `markVerified` unset is two messages: `account.email_changed_by_support` to the
**old** address, and `account.email_verify` to the **new** one. Both are asserted over the whole set
rather than by looking for one named event, because a check for a single message would pass if some
other message went there instead.

The notice to the old address goes **after** the write has succeeded and after its audit row. The old
address is captured before the write (`user` is the row as it was), so nothing is lost by waiting, and a
request that loses the race for the new address, answering 409 and changing nothing, announces nothing.
This is the same discipline `DELETE /admin/users/{id}/sessions/{sessionId}` keeps for a far smaller act:
being signed out by somebody else looks exactly like a compromise from the inside, and moving the whole
account would look like worse.

**The audit names where it went.** The row is `user.email_change` with
`metadata: { from, to, markVerified }`: both addresses, which is what an investigation needs, because the
current row can be changed again by the same actor.

## The control that does exist, and why it is down

`step-up-guard.ts` puts every admin mutation behind a recent-auth wall when the acting admin's 2FA
policy is `required`. Verified in both directions: with `{"super_admin":"required"}` this request
answers `403 STEP_UP_REQUIRED`. The seeded default is
`{"developer":"required","super_admin":"optional",…}`, and `optional` is a no-op by the owner's stated
latitude — so the wall is armed for `developer` and down for `super_admin`, which is the
least-privileged role granting `users:manage`.

That is a control on who and when. It is not a control on any of the three facts above.

## 🔴 Somebody who outranks you (M81 review A1)

Everything above is about a customer's account. On an OPERATOR's account the same act was the whole
panel: a support operator holding `users.edit` set the owner's address to one of their own with
`markVerified`, asked for a sign-in code there and arrived as the owner. The notice to the old
address and the audit row (#816) made that visible afterwards; neither refused it.

An account that holds a role is now moved only by an operator who outranks **every** role it holds
(`assertOutranksEveryRoleOf`, the rule deactivation has used since T81.20): strictly, so a peer is
refused as a senior is, and by the live grants, so a demoted senior is still one. The answer is 403
`role.cannot_act_on_role_at_or_above_your_level`, before the notice and before the write: nobody is told and nothing moves.

An account holding no role is anybody's who holds `users.edit`, as before. The operator's own
account is not compared (nobody outranks themselves, and the route never refused it).

## Why there is no bench record

Metered at 30 an hour, with the reason recorded beside it: it sends mail on an operator's behalf. The
harness saw 429 on every request. S8 asserts the ceiling from the header rather than by spending it.

| #     | Given / When                                                             | Then                                                                                                                          | Class                 |
| ----- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1    | a corrected address, in mixed case                                       | 200; stored lower-cased, and the customer's session survives                                                                  | happy + round-trip    |
| S2    | `markVerified: true`                                                     | `emailVerifiedAt` is set and no verification mail is sent                                                                     | happy                 |
| S3    | 🔴 an ordinary change                                                    | the column is replaced at once; `pendingEmail` stays null (#816)                                                              | round-trip            |
| S4    | 🔴 OTP request + verify against the new address                          | 200, the **same** user id, `isNewUser: false`, their own first name (#816)                                                    | round-trip            |
| S5    | 🔴 the whole notification set                                            | `account.email_changed_by_support` to the **old** address, then `account.email_verify` to the new one (#816)                  | round-trip            |
| S5b   | 🔴 F-282: the address is taken by somebody else in the same moment       | 409, and **no** notice goes to the old address                                                                                | conflict              |
| S6    | 🔴 the audit row                                                         | names the actor and the target, and **both addresses** (`from`, `to`) (#816)                                                  | round-trip            |
| S7    | an address somebody else holds, then one that is not an address          | 409 then 400 naming `email`; the other person keeps their address                                                             | conflict + validation |
| S8    | 🔴 the ceiling the route applies                                         | `x-ratelimit-limit: 30` — the metered tier, not the deployment default                                                        | ratelimit             |
| S9    | an unknown account, a weak admin, then no session                        | 404, 403, 401, and the address is unchanged                                                                                   | unauth + forbidden    |
| A1-E1 | 🔴 a junior (40) on a senior (80), vouched, unvouched and removing       | 403 `role.cannot_act_on_role_at_or_above_your_level` three times; the address, the notice set and the audit log are untouched | forbidden             |
| A1-E2 | a senior on a junior, the developer on a senior                          | 200, and the address moves, at each rank                                                                                      | happy + round-trip    |
| A1-E3 | a peer on a peer; a junior on a senior whose `role` column says CUSTOMER | 403 with the same key, twice                                                                                                  | forbidden             |
| A1-E4 | the junior on a customer, then on their own account                      | 200 both times                                                                                                                | happy                 |

**Not applicable:** `ownership`, `list`, `locale`, `feature-gate`, `pii` (no credential material is in
scope for this body; the detail read covers it).
