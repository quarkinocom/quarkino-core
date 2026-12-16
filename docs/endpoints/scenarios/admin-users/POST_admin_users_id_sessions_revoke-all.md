---
id: POST /admin/users/{id}/sessions/revoke-all
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/{id}/sessions
settings: []
i18n: n/a
notes: '"Revoke others" has no meaning here — the operator holds none of the customer''s sessions to keep, and pretending otherwise would leave one alive with nobody able to say which.'
---

# POST /admin/users/{id}/sessions/revoke-all — scenarios

- **Tier:** 4 · **Auth:** admin (`users.edit` ← `users:manage`) · **p95:** 60 ms
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## Why there is no "revoke others"

The customer's own endpoint has one, and it keeps the caller's current session. An operator holds
none of the customer's sessions, so there is nothing to keep — and a version that tried would leave
exactly one session alive with nobody able to say which. The route's own comment says so.

The count comes back in the body because "signed them out" and "signed out four devices" are different
things to read to somebody on a call.

Following the chain, and the same implementation serving the customer's own endpoint, are
`test/endpoint/admin/user-session-revoke.test.ts`'s subject.

## 🔴 Somebody who outranks you (M81 review A1)

`users.edit` signs a customer out of a lost phone, and it signed the owner of the instance out of
the panel just as well, as often as a junior cared to repeat it: deactivation without the status
change, which has taken rank since T81.20. An account that holds a role is now signed out only by
an operator who outranks **every** role it holds (strictly, by the live grants); otherwise 403
`role.cannot_act_on_role_at_or_above_your_level`, every session stays alive and nobody is notified. An account
holding no role is as before, and so is the operator's own (it is their own access they end). The
single-session route beside this one takes the same rule, since ending them one at a time is ending
them all. The cases are in `test/endpoint/admin/admin-users-privileged.test.ts`.

| #     | Given / When                                                 | Then                                                                                               | Class              |
| ----- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------ |
| S1    | a customer with a live session                               | 200 with a non-zero count; no unrevoked token is left on the account                               | happy + round-trip |
| S2    | an account that does not exist                               | 404                                                                                                | notfound           |
| S3    | an admin without `users:manage`, then no session             | 403 then 401, and the customer stays signed in                                                     | unauth + forbidden |
| A1-S1 | 🔴 a junior (40) on a senior (80), both holding `users.edit` | 403 `role.cannot_act_on_role_at_or_above_your_level`; every session alive, no notice, no audit row | forbidden          |
| A1-S2 | a senior on a junior                                         | 200 with a non-zero count; no unrevoked token is left                                              | happy + round-trip |
| A1-S3 | the junior on a customer, then on their own account          | 200 both times                                                                                     | happy              |

**Not applicable:** `validation` (the id is the only input and it is a path parameter), `conflict`,
`ownership`, `list`, `locale`, `feature-gate`, `ratelimit`, `pii`.
