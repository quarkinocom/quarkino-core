---
id: GET /admin/departments/{id}
auth: admin
feature: "—"
permission: departments.view
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/
settings: []
i18n: n/a
notes: "Another organisation's id answers the same 404 body as an id that does not exist."
---

# GET /admin/departments/{id} — scenarios

- **Auth:** admin, `departments.view` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## One team

The settings page's read of one team. Found by id AND organisation in one query, so there is no first read that could tell the two 404s apart.

## The lenses

- **Super-admin.** 🔒 S2 compares the two error bodies, not only their status.
- **Operator, UI, UX, customer.** Dismissed: a read of one row.

| #   | Given / When                                                   | Then                                           | Class     |
| --- | -------------------------------------------------------------- | ---------------------------------------------- | --------- |
| S1  | a team with a name in two languages                            | 200 with both                                  | happy     |
| S2  | 🔒 another organisation's team; then an id that does not exist | 404 `NOT_FOUND` both, with the same error body | notfound  |
| S3  | no session                                                     | 401 `UNAUTHORIZED`                             | unauth    |
| S4  | an operator without `departments:manage`                       | 403 `FORBIDDEN`, and no table changed          | forbidden |

**Not applicable.** `validation`: no body or query. `round-trip`, `conflict`, `list`: a read. `ownership`: S2. `pii`: no person. `feature-gate`: none. `locale`: maps, unresolved. `ratelimit`: general.
