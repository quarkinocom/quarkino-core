---
id: GET /admin/permissions
auth: admin
feature: "—"
permission: roles.view
test: test/endpoint/roles/permission-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "Generated at read time, so a content type created a moment ago appears with no restart; developer-tier rows are FLAGGED rather than omitted, so a panel can choose between hiding and disabling."
---

# GET /admin/permissions — scenarios

- **Auth:** admin, `roles.view` · **Test:** `test/endpoint/roles/permission-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                                          |
| --- | --------- | -------------- | -------------------------------------------------------------------- |
| S1  | happy     | `users:manage` | 200; every permission this bundle's own routes declare is advertised |
| S2  | forbidden | bare admin     | 403                                                                  |
| S3  | unauth    | guest          | 401                                                                  |

## S1 runs the closure in the direction the existing test does not

`permissions.test.ts` proves the catalogue only advertises permissions the catalogue would accept.
S1 proves the other direction: the **routes** only declare permissions the catalogue advertises.

A route naming a permission no capability expands to is a gate nobody can pass, which is
indistinguishable from one that works until somebody needs to pass it — the #691 shape, which
`legacy-aliases.ts` carries a comment about beside the entry added to end it.

The scenario asserts the catalogue is non-empty before checking membership, because an empty catalogue
satisfies every `not.toContain` and would make the check vacuous in the other direction.

## Existing coverage, referenced rather than repeated

`permissions.test.ts` and `permission-explain.test.ts` are the strongest pair on this surface and
between them meet AC 1 to AC 4; `roles.test.ts` and `grant-expiry.test.ts` meet AC 5 and AC 6. None of
it is restated here. What this document adds is the per-endpoint contract around it.
