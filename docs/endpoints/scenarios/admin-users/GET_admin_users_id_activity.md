---
id: GET /admin/users/{id}/activity
auth: admin
feature: "—"
test: test/endpoint/admin/admin-users.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: [security_log_retention_days]
i18n: per-locale
notes: "The customer's own feed with the subject named — one composition, not a second query, so an operator on a support call sees exactly what the person is describing."
---

# GET /admin/users/{id}/activity — scenarios

- **Tier:** 4 · **Auth:** admin (`users.view` ← `users:manage`) · **p95:** 59 ms
- **Test:** `test/endpoint/admin/admin-users.test.ts`

## The feed itself has a subject-matter file

`test/endpoint/auth/security-activity.test.ts` owns this endpoint's substance, and covers the claims
the route's own description makes: that it is the **same composition** the customer reads at
`/me/security/activity` rather than a second query, that the read is audited, that it carries no email
address at all, that it names the operator when somebody else acted, and that it stops at the
retention horizon using the setting the prune worker uses.

Those are the interesting properties and they are not repeated here. What this document adds is the
contract the endpoint owes as an endpoint: its page shape, and who is refused.

## One composition, and why that is the design

An operator on a support call is looking at a screen the customer is describing over the phone. Two
queries that agree today would eventually disagree — differently ordered, differently truncated,
differently labelled — and the failure mode is an operator confidently reading back something the
customer cannot see.

| #   | Given / When                                       | Then                                                                                                                                                                                                                   | Class              |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a customer with no recorded events                 | 200; a page with the subject named as an actor, and no credential keys                                                                                                                                                 | happy + list       |
| S2  | an unknown account, a weak admin, then no session  | 404, 403, 401                                                                                                                                                                                                          | unauth + forbidden |
| S3  | 🔴 the same two rows, `?createdFrom=` between them | only the later one — the operator's view applies the filters because it IS the customer's composition (#1127); credited to `applies them on the operator's view too` in `test/endpoint/auth/security-activity.test.ts` | list               |

**Not applicable:** `validation`, `round-trip`, `conflict` (read-only), `ownership`, `feature-gate`,
`ratelimit`. `locale` is `security-activity.test.ts`'s ("answers in the caller's language").
