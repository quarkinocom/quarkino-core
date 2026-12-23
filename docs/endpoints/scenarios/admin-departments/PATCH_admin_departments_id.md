---
id: PATCH /admin/departments/{id}
auth: admin
feature: "—"
permission: departments.edit
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}
settings: []
i18n: n/a
notes: "Audited with only the fields that changed; a change that changes nothing is not audited."
---

# PATCH /admin/departments/{id} — scenarios

- **Auth:** admin, `departments.edit` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## What a change records

The audit entry `department.update` names the fields that changed (`changed`), with before and after. Setting a field to the value it already had writes no entry, so the log is a history of changes rather than of saves. Deactivating a team takes it out of every reach decision on the next read (`departmentsOf`), with no cache to bust.

## The lenses

- **Operator.** Re-keying onto a taken key is the same 409 as creation.
- **Super-admin.** 🔒 Another organisation's team is a 404 and is left as it was (S5).
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                  | Then                                                                             | Class      |
| --- | --------------------------------------------- | -------------------------------------------------------------------------------- | ---------- |
| S1  | a new name and `isActive: false`              | 200; both stored, the key kept; one audit entry with `changed: [name, isActive]` | round-trip |
| S2  | `sortOrder` set to the value it already has   | 200, and no audit entry                                                          | happy      |
| S3  | a key another team of this organisation holds | 409 `CONFLICT`; the key unchanged                                                | conflict   |
| S4  | an empty body                                 | 400 `REQUEST_VALIDATION`                                                         | validation |
| S5  | 🔒 another organisation's team                | 404 `NOT_FOUND`; that team still active                                          | notfound   |
| S6  | no session; an operator without the grant     | 401; 403                                                                         | unauth     |

**Not applicable.** `list`: a write. `ownership`: S5. `pii`: no person. `feature-gate`: none. `locale`: maps stored as given. `ratelimit`: general. `forbidden` is S6's second half.
