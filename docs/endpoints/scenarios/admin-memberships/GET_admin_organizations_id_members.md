---
id: GET /admin/organizations/{id}/members
auth: admin
feature: "—"
permission: memberships.list
test: test/endpoint/admin/membership-endpoints.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "`total` as well as the rows — the count is a second query, and a predicate on one and not the other is how a list says '1 of 2'."
---

# GET /admin/organizations/{id}/members — scenarios

- **Auth:** admin, `memberships.list`, **and** `assertMayAdministerOrganization` · **Test:** `test/endpoint/admin/membership-endpoints.test.ts`

## Scenarios

| #   | class                    | actor          | expectation                                                |
| --- | ------------------------ | -------------- | ---------------------------------------------------------- |
| S1  | happy · list · ownership | platform admin | 200; this organisation's members, and `total` agrees       |
| S2  | validation · list        | platform admin | 400 — page size beyond the maximum is refused, not clamped |
| S3  | unauth                   | guest          | 401                                                        |

S1 asserts both that the outsider's id is absent from the rows and that `total` is 1. The service
builds one predicate and hands it to `findMany` and `count` alike for exactly this reason; the
scenario is what keeps that true.

## Existing coverage, referenced rather than repeated

`test/endpoint/admin/organizations.test.ts` is 791 lines and meets all six acceptance criteria of
T30.67, including every lock-out refusal on this surface. None of it is restated here. What this
document adds is the per-endpoint contract around it.
