---
id: PATCH /admin/users/{id}/roles/{roleId}
auth: admin
feature: "—"
permission: roles.permit
test: test/endpoint/roles/permission-endpoints.test.ts
dependsOn:
  - PUT /admin/users/{id}/roles
settings: []
i18n: per-locale
notes: "Bounding a grant is its own act and its own endpoint, so it reads in the audit log as that rather than as a side effect of 'set this person's roles'. The end date applies at the instant with no sweep having run."
---

# PATCH /admin/users/{id}/roles/{roleId} — scenarios

- **Auth:** admin, `roles.permit` · **Test:** `test/endpoint/roles/permission-endpoints.test.ts`

## Scenarios

| #   | class                 | actor          | expectation                                                                                |
| --- | --------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| S1  | 🔴 happy · round-trip | `users:manage` | 200; the capability goes **with** the date and comes back when it is lifted                |
| S2  | notfound              | `users:manage` | 404 on a role the account does not hold                                                    |
| S3  | validation            | `users:manage` | 400 on an `expiresAt` that is not a date, **and the grant is unbounded still**             |
| S4  | forbidden             | bare admin     | 403, **and the grant is unbounded still**                                                  |
| S5  | unauth                | guest          | 401, **and the grant is unbounded still**                                                  |
| S6  | 🔴 forbidden          | `users:manage` | 403 on a later end date, or none, for a role carrying a capability the actor lacks (F-026) |
| S7  | happy                 | `users:manage` | 200 when the date is brought nearer — nothing more is handed out                           |

## 🔴 S1 checks both edges in one sequence, and that is what makes it load-bearing

Setting a date in the past must drop the capability; removing the date must bring it back. A scenario
that only set the date would pass against a write that never resolved, and one that only removed it
would pass against a no-op.

**This scenario is also the only mechanical defence for a blind spot recorded as #986.**
`_meta/role-writes.test.ts` claims to enforce that every role write busts the capability cache, and
its header names the failure it exists for — _"a cache busted from six call sites is a cache that will
one day be busted from five"_. Its check is a substring search over the whole file, so removing one of
seven busts leaves it green, and the whole 21-file fail-closed set green with it.

Sabotage A removed exactly that bust, the one ending `setRoleAssignmentExpiry`, and reddened S1. So
the property survives in this file whatever is decided about the registry.

## 🔴 S6 and S7 — a later date hands out more of the role (F-026)

Moving the end date later, or removing it, gives the person more time with everything the role
carries, so it is handing the role out. The actor must hold each capability the role carries, and
gets 403 if they do not; the grant is left as it was. Bringing the date nearer gives nothing and asks
nothing more. Tests: `test/endpoint/roles/permission-endpoints.test.ts` (the actor holds the role's
capability for S1) and `test/endpoint/roles/rank-and-reach.test.ts`.

## Existing coverage, referenced rather than repeated

`roles.test.ts` and `grant-expiry.test.ts` meet AC 5 and AC 6 between them — the wholesale replace,
the expiry surviving it, the end date taking effect with no sweep having run, and the lock-out floor
refusing a bounded last `instance:manage` holder. None of it is restated here.
