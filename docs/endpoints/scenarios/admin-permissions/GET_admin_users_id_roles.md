---
id: GET /admin/users/{id}/roles
auth: admin
feature: "—"
permission: roles.view
test: test/endpoint/roles/permission-endpoints.test.ts
dependsOn:
  - PUT /admin/users/{id}/roles
settings: []
i18n: per-locale
notes: "The one read on this surface that deliberately does NOT filter by expiry — an expired grant is listed and flagged, because a panel that cannot show 'expired last Tuesday' leaves an operator staring at a person who quietly lost access."
---

# GET /admin/users/{id}/roles — scenarios

- **Auth:** admin, `roles.view` · **Test:** `test/endpoint/roles/permission-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                                                         |
| --- | --------- | -------------- | ----------------------------------------------------------------------------------- |
| S1  | 🔴 happy  | `users:manage` | 200; an **expired** grant is listed and flagged, and the capability set excludes it |
| S2  | notfound  | `users:manage` | 404 on an id that is not a user                                                     |
| S3  | forbidden | bare admin     | 403                                                                                 |
| S4  | unauth    | guest          | 401                                                                                 |
| S5  | notfound  | `users:manage` | 404 on an erased account (`deletedAt` set), as on one that never existed (F-027)    |
| S6  | i18n      | `users:manage` | each role's `label` and `labelKey` as `GET /admin/roles` says them                  |

## 🔴 S1 — the deliberate exemption, asserted so it stays deliberate

Every other read of a role assignment filters on the expiry, and
`_meta/grant-expiry-reads.test.ts` enforces that mechanically. This one does not, and it is listed
there as a **written exemption** rather than left as an omission — the difference between "forgot" and
"decided" being invisible unless somebody writes it down.

S1 holds both halves in one response, because they are different claims: the lapsed grant is
**present and flagged** `expired: true`, and the live one is present and not flagged. A list carrying
only one of them would satisfy a weaker assertion.

The capability set is the other half. Listed does not mean effective: the response shows the expired
role and must not show the capability it used to grant. Sabotage B replaced the unfiltered `where`
with an expiry predicate — the change that would look like a tidy-up to somebody enforcing the sibling
rule — and reddened S1 alone.

## S5 — an erased account has no roles to read

The 404 for an erased account is the same answer as for an id that was never a user, so the read
does not tell an operator that the person once existed (F-027). Test:
`test/endpoint/roles/rank-and-reach.test.ts`.

## Existing coverage, referenced rather than repeated

`roles.test.ts` and `grant-expiry.test.ts` meet AC 5 and AC 6 between them — the wholesale replace,
the expiry surviving it, the end date taking effect with no sweep having run, and the lock-out floor
refusing a bounded last `instance:manage` holder. None of it is restated here.
