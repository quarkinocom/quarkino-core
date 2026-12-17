---
id: PUT /admin/users/{id}/roles
auth: admin
feature: "—"
permission: roles.permit
test: test/endpoint/roles/permission-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Wholesale: roles left out of the body are dropped, and the response carries the RESOLVED capability set rather than the rows it just wrote."
---

# PUT /admin/users/{id}/roles — scenarios

- **Auth:** admin, `roles.permit` · **Test:** `test/endpoint/roles/permission-endpoints.test.ts`

## Scenarios

| #   | class                 | actor          | expectation                                                                     |
| --- | --------------------- | -------------- | ------------------------------------------------------------------------------- |
| S1  | 🔴 happy · round-trip | `users:manage` | 200; the replace drops what was left out, and `capabilities` is the **new** set |
| S2  | notfound              | `users:manage` | 404 on an id that is not a user, **and nothing is written**                     |
| S3  | forbidden             | bare admin     | 403, **and the assignment is unchanged**                                        |
| S4  | unauth                | guest          | 401, **and the assignment is unchanged**                                        |
| S5  | 🔴 forbidden          | `users:manage` | 403 on a newly given role carrying a capability the actor lacks (F-026)         |
| S6  | happy                 | `users:manage` | 200 when the set still names such a role the account already holds              |
| S7  | 🔴 notfound           | `users:manage` | 404 on an erased account (`deletedAt` set), **and nothing is written** (F-027)  |

## 🔴 S1 — `capabilities` is the assertion, not `roles`

AC 5's third clause. The roles array is the easy half and a replace that wrote the rows correctly
would satisfy it. `capabilities` is the **resolved** answer, so a write that landed while the cache
served the pre-write resolution would pass any assertion about `roles` alone and fail this one.

S1 asserts the added capability is present, the dropped one is absent, and then reads the rows back
independently of what the response said. Sabotage C made the replace append instead of replacing —
`deleteMany` narrowed to match nothing — and reddened S1 alone.

## 🔴 S5 to S7 — rank is not reach, and an erased account is not there

A role ranked below the actor can still carry a capability the actor does not hold, and handing it
out is granting it. Every role **newly** given is asked for what it carries (S5, F-026). A role the
account already holds is not asked again, so an operator can still edit the roles of someone who
keeps a grant above their own reach (S6). An account that was erased answers 404, as one that never
existed (S7, F-027). Tests: `test/endpoint/roles/rank-and-reach.test.ts`.

## Existing coverage, referenced rather than repeated

`roles.test.ts` and `grant-expiry.test.ts` meet AC 5 and AC 6 between them — the wholesale replace,
the expiry surviving it, the end date taking effect with no sweep having run, and the lock-out floor
refusing a bounded last `instance:manage` holder. None of it is restated here.
