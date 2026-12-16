---
id: GET /me/cases/
auth: user
feature: "—"
test: test/endpoint/cases/cases.test.ts
dependsOn:
  - POST /me/cases/
settings: []
i18n: n/a
notes: "The list omits `data` — a person's intake answers have no business in a list view."
---

# GET /me/cases/ — scenarios

- **Auth:** user
- **Depends on:** `POST /me/cases/`
- **Test:** `test/endpoint/cases/cases.test.ts`

## The list is a different shape from the detail, deliberately

`caseListSchema` builds its items from `caseSummaryProps` **without** `data`, while
`caseSummarySchema` and `caseDetailSchema` include it. A case's `data` is the person's answers to
an intake form — a passport number, a date of birth, whatever the form asks — and a list view has no
business carrying them. The scenario asserts the field is absent rather than merely empty.

## Scoped in the query, and the count with it

`listUserCases` filters by the caller's id, and the total is counted against the same `where`. A
list that returned no rows but a total of four would have told a caller how many cases somebody else
has — which is the half a scoping bug survives, and AC 3's real content.

## Never cached

`private, no-store` on the response, because the list is one person's applications and a shared or
proxied cache is exactly where they must not sit.

| #   | Given / When                                    | Then                                                          | Class      |
| --- | ----------------------------------------------- | ------------------------------------------------------------- | ---------- |
| S1  | one case                                        | 200; summaries with no `data`, plus `total`/`page`/`pageSize` | happy      |
| S2  | 🔴 a stranger lists while somebody has a case   | no rows **and** `total: 0` (AC 3)                             | ownership  |
| S3  | a **different** input: an account with no cases | 200 `{ cases: [], total: 0 }`                                 | list       |
| S4  | `?page=1&pageSize=1`, then `?page=99`           | one row with `total: 2`; then an empty page                   | list       |
| S5  | `?nonsense=1`                                   | 400 — the query is closed                                     | validation |
| S6  | no credentials, then a garbage bearer token     | 401 both                                                      | unauth     |
| S7  | any read                                        | `cache-control: private, no-store`                            | happy      |

**Not applicable:** `forbidden` (no capability sits above a person's own cases), `notfound` (the
route addresses the caller), `round-trip` (read-only), `conflict`, `feature-gate`, `locale`,
`pii` (asserted on the detail, which is the endpoint that carries the answers), `ratelimit` (app
default).
