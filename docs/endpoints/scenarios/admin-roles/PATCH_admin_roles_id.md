---
id: PATCH /admin/roles/{id}
auth: admin
feature: "—"
permission: roles.edit
test: test/endpoint/roles/role-endpoints.test.ts
dependsOn:
  - POST /admin/roles
settings: []
i18n: per-locale
notes: "`key` is deliberately not editable — it is the address code and seeds use to find a role."
---

# PATCH /admin/roles/{id} — scenarios

- **Auth:** admin, `roles.edit` · **Test:** `test/endpoint/roles/role-endpoints.test.ts`

## Scenarios

| #   | class              | actor          | expectation                                   |
| --- | ------------------ | -------------- | --------------------------------------------- |
| S1  | happy · round-trip | `users:manage` | 200; the label fields, read back from the row |
| S2  | notfound           | `users:manage` | 404 on an id that is not a role               |
| S3  | forbidden          | bare admin     | 403, **and the role is unchanged**            |
| S4  | unauth             | guest          | 401, **and the role is unchanged**            |

S3 and S4 assert the row rather than only the status. A 403 that had already written is a 403 that
tells the operator the opposite of what happened, and the status alone cannot tell the two apart.

## Referenced, not repeated

The level guard on this route is covered in `role-guards.test.ts`, in both of its directions and in
its subtle case — an actor editing **their own** role, which is how an operator would otherwise
promote themselves one field at a time. `roles.edit` itself is not separable from the other five
(#956, and the table in `GET_admin_roles.md`).
