---
id: DELETE /admin/departments/{id}
auth: admin
feature: "—"
permission: departments.destroy
test: test/endpoint/admin/departments.test.ts
dependsOn:
  - GET /admin/departments/{id}
settings: []
i18n: n/a
notes: "Refused with 409 department.in_use naming how many rows still refer to the team; the members go with it."
---

# DELETE /admin/departments/{id} — scenarios

- **Auth:** admin, `departments.destroy` (the capability `departments:manage`), acting in the organisation `X-Organization` names
- **Test:** `test/endpoint/admin/departments.test.ts`

An organisation's departments (#181, D-011 §2): the teams a desk routes work to, and who is on each. They live in the kernel because more than one module will route by them; the helpdesk is the first. Every route acts in the organisation `X-Organization` names, and a department of another organisation answers exactly as one that does not exist: same status, same body.

## What may be deleted

A team nothing refers to is deleted with its members (they cascade: a membership of a deleted team means nothing). A team some row still points at is refused with the count. The references are read off the database's own foreign keys to `departments` that would refuse the delete, so a module that adds one later (the helpdesk's conversations) is counted without the kernel knowing it. The row is locked first, so a reference written between the count and the delete waits and then fails on the missing parent. A team already gone when the lock is taken is a 404, never a 500.

## The lenses

- **Operator.** The 409 says how many, so the desk can say what to move first. Deactivating is the alternative that keeps history.
- **Super-admin.** 🔒 S3.
- **UI, UX, customer.** Dismissed.

| #   | Given / When                                                                | Then                                                                         | Class      |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S1  | a team with one member                                                      | 204; the team and its member gone; one `department.delete` entry             | round-trip |
| S2  | a team two rows of another table refer to, by a key that refuses the delete | 409 `CONFLICT`, key `department.in_use`, the message naming 2; the team kept | conflict   |
| S3  | 🔒 another organisation's team                                              | 404 `NOT_FOUND`; the team kept                                               | notfound   |
| S4  | no session; an operator without the grant                                   | 401; 403                                                                     | unauth     |

**Not applicable.** `validation`: no body. `list`: a write. `ownership`: S3. `pii`: no person. `feature-gate`: none. `locale`: none. `ratelimit`: general. `happy` has one input: a delete has one shape. `forbidden` is S4's second half.
