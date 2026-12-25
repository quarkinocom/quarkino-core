---
id: GET /admin/profile-fields/{id}
auth: admin
feature: "—"
permission: profile_fields.view
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "Readable by a user administrator as well as a configurator — seeing which questions the instance asks is part of administering a person's record."
---

# GET /admin/profile-fields/{id} — scenarios

For an operator acting for one organisation `answerCount` is left out, since it counts everybody's (#222), covered by
`test/endpoint/_meta/instance-writes.test.ts`.

- **Auth:** admin, `profile_fields.view` · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class    | actor             | expectation                                                    |
| --- | -------- | ----------------- | -------------------------------------------------------------- |
| S1  | happy    | `settings:manage` | 200; the definition as declared, `createdAt` and `answerCount` |
| S2  | notfound | `settings:manage` | 404 on an id that is not a definition                          |
| S3  | unauth   | guest             | 401                                                            |

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines) and `capability-flags.test.ts` meet AC 1 to AC 5 between them.
None of it is restated here.
