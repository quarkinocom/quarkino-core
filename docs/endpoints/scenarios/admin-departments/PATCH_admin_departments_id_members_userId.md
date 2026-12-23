---
id: PATCH /admin/departments/{id}/members/{userId}
auth: admin
feature: "—"
permission: departments.edit
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}/members
settings: []
i18n: n/a
notes: "Makes or unmakes a lead; setting it to what it is writes no audit entry."
---

# PATCH /admin/departments/{id}/members/{userId} — scenarios

- **Auth:** admin, `departments.edit` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## The lead

A lead sees and assigns the team's work in the modules that route by teams (the helpdesk's `support_lead`). More than one lead is allowed. Only `isLead` changes.

## The lenses

- **Operator.** Audited as `department.member_update` when it changes.
- **Super-admin.** 🔒 S2's second half.
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                             | Then                              | Class      |
| --- | -------------------------------------------------------- | --------------------------------- | ---------- |
| S1  | `isLead: true`, twice                                    | 200 both; stored; one audit entry | round-trip |
| S2  | a person not on the team; 🔒 another organisation's team | 404 `NOT_FOUND` both              | notfound   |
| S3  | an empty body; no session; an operator without the grant | 400 naming `isLead`; 401; 403     | validation |

**Not applicable.** `conflict`: no unique field. `list`: a write. `ownership`: S2. `pii`: as the roster. `feature-gate`: none. `locale`: none. `ratelimit`: general. `unauth` and `forbidden` are in S3.
