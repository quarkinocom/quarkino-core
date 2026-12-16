---
id: POST /admin/users/{id}/activate
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - POST /admin/users/{id}/deactivate
settings: []
i18n: n/a
notes: "Reactivation restores the access token the deactivation refused — the status is consulted per request, so the token was never invalidated, only ignored."
---

# POST /admin/users/{id}/activate — opening it again

- **Tier:** 4 · **Auth:** admin (`users.edit` and `users.block` ← `users:manage`) · **p95:** 42 ms
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

## The asymmetry with the deactivation, stated because it is easy to miss

Deactivation does two things: it sets the status, and it **revokes the refresh chain permanently**.
Reactivation undoes only the first.

So an access token the customer held before being disabled starts working again — it was never
invalidated, only ignored while the status said DISABLED — while the refresh tokens stay revoked and
they must sign in again once it expires. S1 asserts the first half explicitly, because "the same
cookie works again" reads as a bug until you know the status is what was being checked.

## What one permission closes, the same permission opens (M81 T81.20)

Reactivating used to need `users.edit` where disabling needs `users.block`. It now asks for both,
for one release, on the way to `users.block` alone: an operator trusted to correct a phone number
was never thereby trusted to undo a block somebody else decided on. Both expand from `users:manage`
and from nothing else, so no actor is refused by the addition and no endpoint test can see it; the
two guards, and their order (the first is the published `x-permission`), are read off the
declaration in `test/unit/admin-user-route-guards.test.ts`.

And it takes rank, as the deactivation does and for its mirror image: a senior disabled on purpose
is not put back by a junior. An account holding a role is reopened only by an operator who outranks
every role it holds; a customer's is anybody's who holds the permission.

## Idempotent, not a conflict

Activating an account that is already ACTIVE answers 200. A 409 there would make a panel button that
an operator cannot safely press twice, for a state they were trying to reach anyway.

| #   | Given / When                                                            | Then                                                                               | Class                  |
| --- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| S1  | an account disabled while holding a token                               | 200 ACTIVE; **the same token works again**                                         | happy + round-trip     |
| S2  | an account that is already ACTIVE                                       | 200 — idempotent, not 409                                                          | happy                  |
| S3  | an account that does not exist                                          | 404                                                                                | notfound               |
| S4  | the audit rows after a deactivate/activate pair                         | `user.deactivate` and `user.activate`, each naming the target                      | round-trip             |
| S5  | an admin without `users:manage`, then no session                        | 403 then 401                                                                       | unauth + forbidden     |
| T1  | 🔴 a junior (40) on a disabled senior (80), both holding `users:manage` | 403 `role.cannot_act_on_role_at_or_above_your_level`; stays DISABLED, no audit row | forbidden              |
| T2  | a senior on a disabled junior, then that junior on a disabled customer  | 200 ACTIVE, twice                                                                  | happy + round-trip     |
| T3  | the bulk action: a senior and a customer, run by the junior             | the senior's row fails with `errorKey` = the same key; the customer is ACTIVE      | forbidden + round-trip |

**Not applicable:** `validation` (the id is the only input and it is a path parameter), `conflict`
(the idempotent answer is S2), `ownership`, `list`, `locale`, `feature-gate`, `ratelimit`, `pii`.
