---
id: PATCH /admin/users/{id}/role
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users-privileged.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "🔴 Promotion grants NO capability; demotion takes the password and keeps the grants, so re-promotion restores them (#817)."
---

# PATCH /admin/users/{id}/role — the panel door, not the keys behind it

- **Tier:** 4 · **Auth:** admin (`users.edit` ← `users:manage`) · **p95:** 33 ms
- **Test:** `test/endpoint/admin/admin-users-privileged.test.ts`

## 🔴 Where the bundle's first criterion actually applies (issue AC 1)

AC 1 asks that an admin cannot escalate their own role and cannot grant a capability they do not hold.
Through **this** endpoint nobody can grant any capability at all.

Since #537 a person's access is the set of ROLES they hold, and a promotion writes `role: "ADMIN"` and
a password without touching `RoleAssignment`. Measured: a freshly promoted admin gets **200 on
`/admin/me`** and **403 on every gated route** — the panel answers and nothing inside it does. Both
halves are asserted, because only together do they say what the endpoint does.

The grant surface is `PUT /admin/users/{id}/roles` (M33 T33.1c), which carries the escalation guards,
and it is a later bundle. The comment in `users.routes.ts` says so where `PATCH /:id/admin-role` used
to be.

## 🔴 What the criterion found instead (#817)

Demotion clears the credential and leaves the grant:

| after `role: "CUSTOMER"` |                                    |
| ------------------------ | ---------------------------------- |
| `passwordHash`           | null — the credential is gone      |
| `RoleAssignment` rows    | **1** — the grant is not           |
| a gated route            | 403, blocked by `role !== "ADMIN"` |

Re-promote with a **brand new password** and no roles granted, and every capability is back, including
the one the operator never re-granted. Nothing in the response, the audit row or the panel says which
of "take away their access" and "take away their sign-in" happened.

Not exploitable today — the surviving row reaches nothing while the account says CUSTOMER, and the 403
above is real. It is a surprise rather than a hole, and the surprise is the defect. Pinned as it is,
and sabotage-verified in the fix direction: making the demotion drop the assignments turns the
scenario red.

## Two 409s, and a test that could not tell them apart

Written first with a single admin, and green for the wrong reason: the only admin is also the LAST
admin, so removing the self-demotion guard entirely still produced a 409 from the other rule. A second
admin is what separates the hypotheses, plus a non-vacuity assertion from the other side — the same
request against the **colleague** must succeed.

## 🔴 Promotion is refused when the account kept a grant above the actor (F-025)

Demotion keeps the grants (#817), and a promotion with a new password revives them. So an operator
could bring a demoted senior back, with a password of their own choosing, and hold the keys to an
account that outranks them. The promotion now asks the actor to outrank every live role grant the
account kept, and answers 403 when they do not (S9). An account whose grants all sit below the actor
is still promoted (S10). Tests: `test/endpoint/roles/rank-and-reach.test.ts`.

## Promotion requires a password, and it is not a lesser one

An admin signs in with a password and a customer has none, so a promotion without one would create an
account that cannot use the door it was just given (400). `acceptPassword` puts it through the same
policy an admin's own change goes through: a password set FOR somebody is held to the same bar.

| #   | Given / When                                                      | Then                                                                           | Class              |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ |
| S1  | 🔴 a customer promoted to ADMIN                                   | 200; **zero** role assignments; `/admin/me` 200 and every gated route 403      | happy + round-trip |
| S2  | promoting without a password                                      | 400; they stay a CUSTOMER                                                      | validation         |
| S3  | 🔴 demote, then re-promote with a new password and no grants      | every capability is back, `settings:manage` among them (#817)                  | round-trip         |
| S4  | the operator's own demotion, with a colleague present             | 409 — and the same request against the colleague is 200                        | conflict           |
| S5  | the role somebody already holds                                   | 200, a no-op — no password is written                                          | happy              |
| S6  | an unknown id, then a successful promotion's body                 | 404; and no password, hash or credential key in the answer                     | notfound           |
| S7  | the audit row left behind                                         | `user.role_change` naming the actor, the target and the new role — no password | round-trip         |
| S8  | an admin without `users:manage`, then no session                  | 403 then 401, and the role is unchanged                                        | unauth + forbidden |
| S9  | 🔴 promoting an account that kept a grant above the actor (F-025) | 403; the account stays a CUSTOMER with no password                             | forbidden          |
| S10 | promoting an account that holds nothing above the actor           | 200 — the refusal is for rank, not for any kept grant                          | happy              |

**Not applicable:** `ownership`, `list`, `locale`, `feature-gate`, `ratelimit`, `pii` (asserted inside
S6 rather than as its own row).
