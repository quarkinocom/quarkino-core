---
id: GET /admin/departments/
auth: admin
feature: "—"
permission: departments.list
test: test/endpoint/admin/departments.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Only the acting organisation's teams, by sortOrder then key, each with its member count; `isActive` narrows."
---

# GET /admin/departments/ — scenarios

- **Auth:** admin, `departments.list` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## What the list is for

The desk's settings page and every picker that routes work to a team. Each row carries `memberCount`, the number of rows on the team, which is not the number in force: a suspended member is counted and does not reach anything. The roster says which are in force.

## The lenses

- **Operator.** Sorted by `sortOrder` then `key`, so the order an operator set is the order a picker shows. Search is by key.
- **Super-admin.** 🔒 Two organisations each holding a team keyed `sales` see one row each (S1), and the leakage matrix holds the same for every scoped read.
- **UI.** `name` is a locale map the client picks from; the list does not resolve it, because the settings page edits every language.
- **Customer, UX.** Dismissed: no customer reaches the route, and the list is one call.

| #   | Given / When                                        | Then                                                                           | Class      |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- |
| S1  | two teams here and one in another organisation      | 200; only this organisation's two, by `sortOrder` then key, with `memberCount` | happy      |
| S2  | `?isActive=false`; and an organisation with no team | the inactive team only; then `departments: []`, `total: 0`                     | list       |
| S3  | an unknown query parameter                          | 400 `REQUEST_VALIDATION`                                                       | validation |
| S4  | no session                                          | 401 `UNAUTHORIZED`                                                             | unauth     |
| S5  | an operator without `departments:manage`            | 403 `FORBIDDEN`, and no table changed                                          | forbidden  |

**Not applicable.** `notfound`: no id. `round-trip`, `conflict`: a read. `ownership`: held by S1's second organisation. `pii`: no person in a team row. `feature-gate`: the kernel's, behind no feature. `locale`: names are returned as maps, not resolved. `ratelimit`: the admin surface's general limit.

## What the work found

Measured (`docs/endpoints/perf/GET_admin_departments.json`) over sixty-one teams of the root organisation, each counting its members, on the built artifact: p95 31 ms.
