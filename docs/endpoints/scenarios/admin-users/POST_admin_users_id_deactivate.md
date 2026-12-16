---
id: POST /admin/users/{id}/deactivate
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "🔴 Takes effect on the victim's NEXT request, not at token expiry — proved with a cookie issued before the act."
perf:
  notBenchable: "a deactivated account is a 409 or a no-op on every request after the first, and each run also revokes the target's refresh chain — a bench would measure the guard and leave the dataset changed"
---

# POST /admin/users/{id}/deactivate — closing the door

- **Tier:** 4 · **Auth:** admin (`users.block` ← `users:manage`)
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

## 🔴 The one assertion the criterion actually asks for (issue AC 2)

"Deactivation takes effect on the victim's next request rather than at token expiry, **proved by using
their existing cookie**." The criterion names its own method, and it is right to: a test that signed
the customer in again afterwards would pass against an implementation that simply waits for the JWT
to lapse.

So S1 issues a token pair the way a sign-in does, uses it, deactivates the account, and uses the same
token again. 200 then 401. Both halves of the credential are covered — the access token stops being
honoured because the status is consulted per request, and `revokeAllRefreshTokensForUser` closes the
refresh chain so no new access token can be minted from it.

Sabotage-verified by removing the revoke call: S1 goes red on the refresh count.

## `users.block` is its own action

The route declares `users.block`, not `users.edit`. Blocking somebody is a different decision from
correcting their phone number. No role can hold one without the other today, since both expand from
`users:manage` alone, so no actor can show which of the two the route asks for: the declaration is
read directly in `test/unit/admin-user-route-guards.test.ts`.

## 🔴 Somebody who outranks you (M81 T81.20)

`users.block` used to be enough against anybody but the last administrator, so a support operator
could disable the owner of the instance and end every session they had. An account that holds a
role is now closed only by an operator who outranks **every** role it holds (`assertOutranks`, the
rule demotion has used since #817): strictly, so a peer is refused as a senior is. The check stands
before the write, which is what "the target's sessions are untouched" rests on.

Every actor in T1 to T8 holds `users:manage`. What differs between two of them is the level alone
(a developer at 100, a super-admin at 80, a minted role at 40), so none of the 403s can have come
from the permission gate, and each is paired with the same request from an actor who does outrank
the target. The rule reads the live grants and not `User.role` (T5): a demoted account keeps its
grants and is a senior again the day it is promoted.

A role held through a membership in an organisation is not compared, on either side.

## Two guards that both answer 409, and only one of them is this one

An operator cannot deactivate themselves, and nobody can deactivate the last active admin (or the last
holder of `instance:manage`, since #537). Both produce 409.

That mattered in the neighbouring role document, where a test with one admin in the fixture could not
tell the two apart. Here S2 is written the same way and carries the same caveat: with a single admin
present, the self rule and the last-admin rule are indistinguishable by status code alone.

| #   | Given / When                                                            | Then                                                                                            | Class                  |
| --- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | 🔴 a cookie issued **before** the deactivation                          | 200 `DISABLED`; the same cookie 401s, and no refresh token is left unrevoked                    | happy + round-trip     |
| S2  | the operator's own account                                              | 409, and they stay ACTIVE                                                                       | conflict               |
| S3  | an account that does not exist                                          | 404                                                                                             | notfound               |
| S4  | the audit row left behind                                               | one `user.deactivate`, naming the operator and the target                                       | round-trip             |
| S5  | an admin without `users:manage`, then no session                        | 403 then 401, and the customer stays signed in                                                  | unauth + forbidden     |
| T1  | 🔴 a junior (40) on a senior (80), both holding `users.block`           | 403 `role.cannot_act_on_role_at_or_above_your_level`; ACTIVE, every session alive, no audit row | forbidden              |
| T2  | a super-admin on the developer, and on a peer                           | 403 with the same key, twice; both stay ACTIVE                                                  | forbidden              |
| T3  | a senior on a junior, the developer on a senior                         | 200 `DISABLED`, sessions ended, at each rank                                                    | happy + round-trip     |
| T4  | the junior on a customer                                                | 200: an account holding no role is anybody's who holds `users.block`                            | happy                  |
| T5  | the junior on a senior whose `role` column says CUSTOMER                | 403: the grants are read, not the column                                                        | forbidden              |
| T6  | a senior on their own account, a peer present                           | 409 `user.no_self_deactivate`, not the rank refusal                                             | conflict               |
| T7  | a senior on the only holder of `instance:manage`, ranked below them     | 409 `user.last_instance_admin`                                                                  | conflict               |
| T8  | 🔴 the bulk action: a customer, a senior, a customer, run by the junior | the senior's row fails with `errorKey` = the same key; the two others are `DISABLED`            | forbidden + round-trip |
| T9  | the same batch run by the developer                                     | all three rows succeed                                                                          | happy                  |

**Not applicable:** `validation` (the id is the only input and it is a path parameter), `ownership`,
`list`, `locale`, `feature-gate`, `ratelimit` (the admin default), `pii`.
