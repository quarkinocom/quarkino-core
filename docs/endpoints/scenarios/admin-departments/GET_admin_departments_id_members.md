---
id: GET /admin/departments/{id}/members
auth: admin
feature: "—"
permission: departments.view
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}
settings: []
i18n: n/a
notes: "Leads first; each member carries membershipStatus and inForce, so a suspended or expired member is listed and shown as not in force."
---

# GET /admin/departments/{id}/members — scenarios

- **Auth:** admin, `departments.view` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## Listed is not in force

A person stays on a team while their organisation membership is suspended or expired; the row is inert, not removed, so lifting the suspension restores it. Each member carries `membershipStatus` (as `effectiveStatus` computes it, or `NONE`) and `inForce`. The reach read (`departmentsOf`) is the one that grants anything, and it filters on the same terms in its own query.

## The lenses

- **Operator.** Leads first, then by when they joined; one fixed order on a roster (the `NO_FILTERS` row says why).
- **Customer.** 🔒 The body carries the member's email and name and nothing of their credentials (S1).
- **Super-admin.** 🔒 S3.
- **UI, UX.** Dismissed: one call fills the roster.

| #   | Given / When                                              | Then                                                                                                            | Class    |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------- |
| S1  | a lead and a suspended member                             | 200; the lead first with `inForce: true`; the other `SUSPENDED`, `inForce: false`; no credential field anywhere | happy    |
| S2  | an empty team, `?page=1&pageSize=1`; then `pageSize=1000` | `members: []`, `total: 0`; then 400                                                                             | list     |
| S3  | 🔒 another organisation's team                            | 404 `NOT_FOUND`                                                                                                 | notfound |
| S4  | no session; an operator without the grant                 | 401; 403                                                                                                        | unauth   |

**Not applicable.** `round-trip`, `conflict`: a read. `ownership`: S3. `pii`: S1 over the whole body. `feature-gate`: none. `locale`: none. `ratelimit`: general. `validation` is S2's second half, `forbidden` S4's.

## What the work found

Measured (`docs/endpoints/perf/GET_admin_departments_id_members.json`) over a team holding every account with a root membership, on the built artifact: p95 44 ms.
