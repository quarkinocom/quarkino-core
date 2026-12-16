---
id: DELETE /admin/users/{id}/sessions/{sessionId}
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/{id}/sessions
settings: []
i18n: n/a
notes: "Revokes the whole rotation CHAIN, not the row named — and answers 200 with a body, because the operator has to read back whose session they ended."
perf:
  notBenchable: "the chain is revoked after the first request, so every other one takes the 404 path — the harness's 99%-2xx floor refuses the record"
---

# DELETE /admin/users/{id}/sessions/{sessionId} — scenarios

- **Tier:** 4 · **Auth:** admin (`users.edit` ← `users:manage`)
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## Following the chain is the feature

`test/endpoint/admin/user-session-revoke.test.ts` owns it: the descendant a customer rotated into
between the listing and the click, a chain several rotations long, the customer being notified because
being signed out by somebody else looks exactly like a compromise from the inside, and the audit row
against the operator. Not repeated here.

## 🔴 404 for a session that is not this account's

Not 403. A 403 would let an operator hold a session id against an account it does not belong to and
have the difference reported back — an existence oracle over other people's devices.

Sabotage-verified by unscoping the lookup (`findRefreshTokenForUser` ignoring its `userId`): S2 goes
red, and the victim's row survives, which is the half a status code alone cannot prove.

## 200 with a body, not 204

The operator needs to be told which account they just signed out, because the confirmation is what
they read back to the person on the phone. Written the other way round first, which is how the
contract was found.

## 🔴 Somebody who outranks you (M81 review A1)

The rule of `POST /admin/users/{id}/sessions/revoke-all`, because ending an operator's sessions one
at a time is ending them all: an account that holds a role loses a session only to an operator who
outranks every role it holds, or to itself; otherwise 403
`role.cannot_act_on_role_at_or_above_your_level` and the session stays alive. The rank is read before the
session is looked up, so the refusal says nothing about whether the id exists. The cases are A1-S1
and A1-S2 of `test/endpoint/admin/admin-users-privileged.test.ts`.

| #     | Given / When                                     | Then                                                                                | Class              |
| ----- | ------------------------------------------------ | ----------------------------------------------------------------------------------- | ------------------ |
| S1    | one of this account's sessions                   | 200 naming the account; the row is revoked and the listing is empty                 | happy + round-trip |
| S2    | 🔴 a session id belonging to somebody else       | 404, and **their** session is still live                                            | notfound           |
| S3    | an admin without `users:manage`, then no session | 403 then 401, and the session survives both                                         | unauth + forbidden |
| A1-S1 | 🔴 a junior (40) on a session of a senior (80)   | 403 `role.cannot_act_on_role_at_or_above_your_level`, and the session is still live | forbidden          |
| A1-S2 | a senior on a session of a junior                | 200, and the session is revoked                                                     | happy + round-trip |

**Not applicable:** `validation` (both inputs are path parameters), `conflict`, `list`, `locale`,
`feature-gate`, `ratelimit`, `pii`. `ownership` is exercised as S2 — the account in the path is the
scope, and a session outside it is not found.
