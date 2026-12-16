---
id: DELETE /admin/profile-fields/{id}
auth: admin
feature: "—"
permission: profile_fields.destroy
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "Refused while anybody still answers it, and the refusal names the count — 'refused' alone leaves an operator not knowing whether one person answered or four thousand."
---

# DELETE /admin/profile-fields/{id} — scenarios

- **Auth:** admin, `profile_fields.destroy` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class                   | actor                   | expectation                                                 |
| --- | ----------------------- | ----------------------- | ----------------------------------------------------------- |
| S1  | happy · round-trip      | `settings:manage`       | 200; a definition nobody ever answered is gone              |
| S2  | 🔴 conflict · ownership | `settings:manage`       | 400 refused while answered, **naming how many**, row intact |
| S3  | notfound                | `settings:manage`       | 404 on an id that is not a definition                       |
| S4  | 🔴 forbidden            | `users:manage` **only** | 403, **and the definition survives** (AC 5)                 |
| S5  | unauth                  | guest                   | 401, **and the definition survives**                        |

## S2 asserts the count, not only the refusal

AC 4's second clause. The answer to "may I delete this" is _refuse_, not _orphan with a force flag_:
the values live in a shared JSONB bag where an orphan is invisible, so the only way anybody would learn
one existed is a later definition claiming the same key and inheriting somebody's old answer.

The count is the actionable half. Sabotage E raised the threshold beyond reach — control flow
untouched, so the change typechecks — and reddened S2 alone.

## 🔴 The AC 5 refusal is attributable

`users:manage` grants `profile_fields` read-only; `settings:manage` grants the writes. Sabotage A
widened `users:manage` to full write and reddened exactly the four AC 5 scenarios and nothing else, so
this 403 is caused by the permission its title names rather than by an actor holding nothing. The
actor is `asAdminWithCapability`, never `asAdmin` — the latter picks a system role that also carries
`settings:manage`.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines) meets AC 1 to AC 5 between it and its two siblings. None of it is
restated here.
