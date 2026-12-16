---
id: GET /admin/roles/{id}
auth: admin
feature: "—"
permission: roles.view
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn:
  - POST /admin/roles
settings: []
i18n: per-locale
notes: "Carries the holder count, which is what makes the delete refusal on the sibling route actionable."
---

# GET /admin/roles/{id} — scenarios

- **Auth:** admin, `roles.view` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## Scenarios

| #   | class     | actor          | expectation                                    |
| --- | --------- | -------------- | ---------------------------------------------- |
| S1  | happy     | `users:manage` | 200; the grant set and how many people hold it |
| S2  | notfound  | `users:manage` | 404 on an id that is not a role                |
| S3  | forbidden | bare admin     | 403                                            |
| S4  | unauth    | guest          | 401                                            |

The holder count is not decoration. `DELETE /admin/roles/{id}` refuses while anyone holds the role
and names the number in its message; this is the surface a panel reads that number from before
offering the operator a `reassignTo`, so the two endpoints are documented as a pair.

`roles.view` is not separable from the other five — see the collapse table in
`GET_admin_roles.md` (#956).
