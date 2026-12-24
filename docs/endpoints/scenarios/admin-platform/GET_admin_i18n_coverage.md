---
id: GET /admin/i18n/coverage
auth: admin
feature: n/a
test: test/endpoint/admin/i18n-workbench.test.ts
dependsOn: []
settings: []
i18n: reports per entityType and locale
notes: "AC 5 asks that the counts match the translation ROWS. The rows are written directly here, so the report cannot be counting what the suite did through the API."
---

# GET /admin/i18n/coverage — what is still untranslated

- **Auth:** admin (the entityType's own capability) · **Feature:** none
- **Test:** `test/endpoint/admin/i18n-workbench.test.ts`

## Already covered elsewhere

M28 T28.9 proves coverage identifying the entities missing a field. Referenced.

## The independence AC 5 actually asks for

> The i18n coverage report's counts match the translation rows.

The M28 scenario writes through the API and compares the report to what it wrote. That cannot
separate _the report counts rows_ from _the report counts what this suite did_ — both hypotheses
produce the same numbers.

S1 writes the rows with `createMany` and never touches the write endpoint: three terms, two
translated, and the report must say `total: 3, translated: 2` with the third named in `missing`.

## The day a locale is added

S2 is the empty case, and it is the one an operator sees first. `total: 2, translated: 0` with both
entities listed is the honest answer; a report that returned nothing at all for an untouched locale
would read as "there is nothing to do", which is the opposite of the truth.

## Scenarios

| #   | Class      | Expect                                                                   |
| --- | ---------- | ------------------------------------------------------------------------ |
| S1  | happy      | 200 — counts match rows written outside the API; each gap has its `name` |
| S2  | list       | 200 — an untranslated locale reports everything missing                  |
| S3  | validation | 400 — the query parameters are required                                  |
| S4  | unauth     | 401 — no cookie                                                          |

## Only the rows the caller may see (F-045)

Coverage counts and lists only the rows the surface's `allows` lets the caller see: an operator with
`settings:manage` alone is not told the keys of the developer-only settings that still need a
translation.
