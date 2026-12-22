---
id: GET /admin/field-metadata/option-sources
auth: admin
feature: "—"
permission: session
test: test/endpoint/admin/field-option-sources.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Open to any signed-in operator: it names registered sources and carries no data (#146)."
---

# GET /admin/field-metadata/option-sources — scenarios

- **Auth:** admin, any signed-in operator · **Test:** `test/endpoint/admin/field-option-sources.test.ts`

## Scenarios

| #   | class     | actor    | expectation                                                                                                                                |
| --- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| S1  | happy     | admin    | 200; every composed source with `key`, `labelKey` (null when none), `description`, `since`; a name that exists in both languages (F-146.4) |
| S2  | unauth    | guest    | 401                                                                                                                                        |
| S3  | forbidden | customer | 403, a customer is not an operator                                                                                                         |
