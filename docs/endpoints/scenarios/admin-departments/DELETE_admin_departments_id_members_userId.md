---
id: DELETE /admin/departments/{id}/members/{userId}
auth: admin
feature: "—"
permission: departments.edit
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}/members
settings: []
i18n: n/a
notes: "Takes the person off the team and leaves their organisation membership; removing them from the organisation removes their teams there."
---

# DELETE /admin/departments/{id}/members/{userId} — scenarios

- **Auth:** admin, `departments.edit` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## Off the team, not out of the organisation

The person's membership of the organisation is untouched. The reverse holds too: removing a person from an organisation (`DELETE /admin/organizations/{id}/members/{userId}`) removes their places on that organisation's teams in the same transaction, and only that organisation's (held in the test's `departmentsOf` block).

## The lenses

- **Operator.** Audited as `department.member_remove`.
- **Super-admin.** 🔒 S2's second half leaves the other organisation's row.
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                                           | Then                                                                 | Class      |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------- |
| S1  | a person on the team                                                   | 204; the row gone, the organisation membership kept; one audit entry | round-trip |
| S2  | a person not on the team; 🔒 another organisation's team with a member | 404 both; that member kept                                           | notfound   |
| S3  | no session; an operator without the grant                              | 401; 403                                                             | unauth     |

**Not applicable.** `validation`: no body. `conflict`: a delete. `list`: a write. `ownership`: S2. `pii`: no body. `feature-gate`: none. `locale`: none. `ratelimit`: general. `forbidden` is S3's second half.
