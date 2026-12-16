---
id: POST /admin/profile-fields/{id}/deactivate
auth: admin
feature: "—"
permission: profile_fields.edit
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "Retiring a question, not destroying it: the field leaves the editor, the answers stay, and there is a way back through PATCH."
---

# POST /admin/profile-fields/{id}/deactivate — scenarios

- **Auth:** admin, `profile_fields.edit` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class              | actor                   | expectation                                                |
| --- | ------------------ | ----------------------- | ---------------------------------------------------------- |
| S1  | happy · round-trip | `settings:manage`       | 200; inactive on the row, **and reversible through PATCH** |
| S2  | notfound           | `settings:manage`       | 404 on an id that is not a definition                      |
| S3  | 🔴 forbidden       | `users:manage` **only** | 403, **and the definition is still active** (AC 5)         |
| S4  | unauth             | guest                   | 401, **and the definition is still active**                |

S1 asserts the way back as well as the way out. Deactivation is the documented alternative to deleting
a definition people have answered — _"retire the question, keep the answers"_ — and a retirement with
no return would make it a deletion with extra steps, which is not what the delete refusal sends
operators here for.

## 🔴 The AC 5 refusal is attributable

`users:manage` grants `profile_fields` read-only; `settings:manage` grants the writes. Sabotage A
widened `users:manage` to full write and reddened exactly the four AC 5 scenarios and nothing else, so
this 403 is caused by the permission its title names rather than by an actor holding nothing. The
actor is `asAdminWithCapability`, never `asAdmin` — the latter picks a system role that also carries
`settings:manage`.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines) meets AC 1 to AC 5 between it and its two siblings. None of it is
restated here.
